/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional lightweight first-person walkthrough navigation plugin
 * (`three-live/walkthrough`, `dist/three-live-walkthrough.min.js`) built on the
 * shared `ThreeLivePlugin` contract (`three-live/src/plugin.ts`) with 0 B added
 * to core `<three-live>` bundles.
 *
 * Provides hybrid flat-screen walkthrough navigation & scene interaction:
 * - Click-drag look (desktop & touch) + optional Pointer Lock (`P`)
 * - WASD / Arrow keys walking (`Shift` sprint), gravity & jumping (`Space`),
 *   crouching (`C` toggle or `Ctrl` hold with ceiling headroom check), and
 *   free-flight (`Shift+F` toggle or `navigation="fly"`, `Space`/`E` up, `Ctrl`/`Q` down)
 * - Click / tap on walkable surfaces to smoothly glide to that location
 * - Integrated `KHR_interactivity` interaction (`E` key, click on interactive
 *   doors/drawers/windows/elevators, Pointer Lock reticle, and optional
 *   `auto-open-doors` proximity triggers)
 * - Dynamic live-transform raycast collision (opened doors stop blocking) &
 *   moving-platform riding (elevators carry the walker smoothly between floors)
 * - Yields automatically to `<xr-live>` `spatial-locomotion` during WebXR sessions
 */

import {getRegisteredPlugins, type ThreeLivePlugin} from '../plugin';
import {entryMeshes} from '../renderer-adapter';
import {
  decodeBufferAttributeToFloat32,
  decodeIndexAttribute,
} from '../accessor';

// tslint:disable:no-any Viewer/DOM interop types.

export type WalkthroughNavigationMode = 'orbit' | 'walkthrough' | 'fly';
export type WalkthroughCollisionMode = 'auto' | 'none';
export type WalkthroughArrowKeysMode = 'turn' | 'look' | 'strafe';
export type WalkthroughAction =
  | 'forward'
  | 'backward'
  | 'strafeLeft'
  | 'strafeRight'
  | 'turnLeft'
  | 'turnRight'
  | 'lookUp'
  | 'lookDown'
  | 'levelPitch'
  | 'sprint'
  | 'jump'
  | 'crouch'
  | 'crouchHold'
  | 'flyToggle'
  | 'flyUp'
  | 'flyDown'
  | 'interact'
  | 'pointerLock';
export type WalkthroughKeyBindings = Record<WalkthroughAction, string[]>;
export type WalkthroughKeyBindingsInput = Partial<
  Record<WalkthroughAction, readonly string[]>
>;
export type WalkthroughInteractKind =
  | 'door'
  | 'window'
  | 'drawer'
  | 'elevator'
  | 'interactive';

export interface WalkthroughPose {
  /** Foot position `[x, y, z]` in meters (camera eye is at `y + eyeHeight`). */
  position: [number, number, number];
  /** Horizontal yaw in degrees (`0` faces `-Z`, positive turns left / CCW). */
  yawDeg: number;
  /** Vertical pitch in degrees (`[-85, +85]`, positive looks up). */
  pitchDeg: number;
  /** Live eye height above feet in meters (interpolates between standing & crouching). */
  eyeHeight: number;
  /** True when standing on a walkable floor or moving platform. */
  grounded: boolean;
  /** True while crouched (or held crouched under a low overhang). */
  crouching: boolean;
  /** True when free-flight mode (`F` / `navigation="fly"`) is active. */
  flying: boolean;
  /** Current vertical velocity in m/s. */
  vy: number;
}

export interface WalkthroughRayHit {
  distance: number;
  point: [number, number, number];
  normal: [number, number, number];
  meshName: string;
  meshIndex: number;
  nodeIndex: number;
  walkable: boolean;
  mesh?: any;
  /** Instance index when the hit mesh is `EXT_mesh_gpu_instancing`-instanced. */
  instanceId?: number;
}

export interface WalkthroughInteractTarget {
  kind: WalkthroughInteractKind;
  label: string;
  targetNodeIndex: number;
  hit: WalkthroughRayHit;
}

export interface WalkthroughBookmark {
  name: string;
  /** Foot position `[x, y, z]` in meters. */
  position: [number, number, number];
  /** Optional eye-level position `[x, y, z]` in meters (converted to foot height via `eyeHeight`). */
  eyePosition?: [number, number, number];
  /** Horizontal yaw in degrees (`0` faces `-Z`). */
  yawDeg?: number;
  /** Vertical pitch in degrees (`[-85, +85]`). */
  pitchDeg?: number;
  /** Optional shorthand aliases accepted in `scene.userData.bookmarks`. */
  yaw?: number;
  pitch?: number;
  /** Optional 3D world point `[tx, ty, tz]` to look at when `yawDeg`/`pitchDeg` are omitted. */
  target?: [number, number, number];
  /** Optional vertical field of view override in degrees (`[12, 110]`). */
  fovDeg?: number;
  /** Optional vertical architectural lens shift (`[-0.35, 0.35]`). */
  lensShift?: number;
}

export type WalkthroughBookmarkInput = Omit<WalkthroughBookmark, 'position'> & {
  position?: [number, number, number];
  eyePosition?: [number, number, number];
};

export interface WalkthroughHostElement extends HTMLElement {
  viewer?: any;
  walkthroughController?: WalkthroughController;
  setNavigationMode?: (mode: WalkthroughNavigationMode) => void;
  getNavigationMode?: () => WalkthroughNavigationMode;
  setWalkFov?: (fov: number | null) => void;
  getWalkFov?: () => number | null;
  setArrowKeys?: (mode: WalkthroughArrowKeysMode) => void;
  getArrowKeys?: () => WalkthroughArrowKeysMode;
  setTurnSpeed?: (degPerSec: number) => void;
  getTurnSpeed?: () => number;
  setKeyBindings?: (bindings: WalkthroughKeyBindingsInput | null) => void;
  getKeyBindings?: () => WalkthroughKeyBindings;
  levelPitch?: () => void;
  setFlightMode?: (enabled: boolean) => void;
  setCrouching?: (enabled: boolean) => void;
  jump?: () => boolean;
  interact?: () => WalkthroughInteractTarget | null;
  getBookmarks?: () => WalkthroughBookmark[];
  setBookmarks?: (bookmarks: readonly WalkthroughBookmarkInput[]) => void;
  goToBookmark?: (
    nameOrIndex: string | number,
    options?: {duration?: number},
  ) => boolean;
  teleportTo?: (
    x: number,
    y: number,
    z: number,
    yawDeg?: number,
    pitchDeg?: number,
  ) => void;
  __tlWalkthroughInstalled?: boolean;
}

const OBSERVED_ATTRS = [
  'navigation',
  'eye-height',
  'crouch-height',
  'auto-crouch',
  'camera-start',
  'walk-speed',
  'walk-fov',
  'arrow-keys',
  'turn-speed',
  'key-bindings',
  'max-glide-distance',
  'jump-speed',
  'gravity',
  'collision',
  'collision-max-mesh-tris',
  'interact-distance',
  'auto-open-doors',
  'bookmarks-ui',
];

const DEFAULT_TURN_SPEED_DEG = 85;
const MIN_TURN_SPEED_DEG = 15;
const MAX_TURN_SPEED_DEG = 360;
const PITCH_SPEED_SCALE = 0.75;

const ALT_TURN_REMAP: ReadonlyArray<
  readonly [WalkthroughAction, WalkthroughAction, string]
> = [
  ['turnLeft', 'strafeLeft', 'ArrowLeft'],
  ['turnRight', 'strafeRight', 'ArrowRight'],
  ['forward', 'lookUp', 'ArrowUp'],
  ['backward', 'lookDown', 'ArrowDown'],
];

function parseArrowKeysMode(
  raw: string | null | undefined,
): WalkthroughArrowKeysMode {
  const s = raw?.trim().toLowerCase();
  return s === 'look' || s === 'strafe' ? s : 'turn';
}

function parseTurnSpeedDeg(raw: string | null | undefined): number {
  if (!raw) return DEFAULT_TURN_SPEED_DEG;
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/(?:deg\/s|dps|deg)$/, '');
  const n = s ? Number(s) : NaN;
  return Number.isFinite(n)
    ? Math.max(MIN_TURN_SPEED_DEG, Math.min(MAX_TURN_SPEED_DEG, n))
    : DEFAULT_TURN_SPEED_DEG;
}

// Ordered so indices 0..7 are bookmark-cancelling movement/look actions,
// 8..9 are flyUp/flyDown, 10..11 are sprint/crouchHold (0..11 = continuous),
// and 12..17 are discrete actions.
const BASE_KEY_BINDINGS: WalkthroughKeyBindings = {
  forward: ['KeyW', 'ArrowUp'],
  backward: ['KeyS', 'ArrowDown'],
  strafeLeft: ['KeyA'],
  strafeRight: ['KeyD'],
  turnLeft: ['ArrowLeft'],
  turnRight: ['ArrowRight'],
  lookUp: ['PageUp'],
  lookDown: ['PageDown'],
  flyUp: ['Space', 'KeyE'],
  flyDown: ['ControlLeft', 'ControlRight', 'KeyQ'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  crouchHold: ['ControlLeft', 'ControlRight'],
  levelPitch: ['Home'],
  jump: ['Space'],
  crouch: ['KeyC'],
  flyToggle: ['KeyF'],
  interact: ['KeyE'],
  pointerLock: ['KeyP'],
};

const WALKTHROUGH_MODAL_SEL = 'dialog[open],[role="dialog"],[aria-modal="true"]';

function isVisibleModalEl(el: Element): boolean {
  const s = (el as HTMLElement).style;
  if (s && (s.display === 'none' || s.visibility === 'hidden')) return false;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('hidden')) return false;
  if (typeof getComputedStyle === 'function') {
    try {
      const cs = getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
    } catch {
      // Ignore synthetic/detached test elements.
    }
  }
  return true;
}

function hasOpenModalDialog(target: HTMLElement | null): boolean {
  if (target && typeof target.closest === 'function') {
    const ancestor = target.closest(WALKTHROUGH_MODAL_SEL);
    if (ancestor && isVisibleModalEl(ancestor)) return true;
  }
  if (typeof document !== 'undefined') {
    if (typeof document.querySelectorAll === 'function') {
      const list = document.querySelectorAll(WALKTHROUGH_MODAL_SEL);
      for (let i = 0; i < list.length; i++) {
        if (isVisibleModalEl(list[i])) return true;
      }
    } else if (typeof document.querySelector === 'function') {
      const m = document.querySelector(WALKTHROUGH_MODAL_SEL);
      if (m && isVisibleModalEl(m)) return true;
    }
  }
  return false;
}

const WALKTHROUGH_ACTIONS = Object.keys(
  BASE_KEY_BINDINGS,
) as WalkthroughAction[];

function presetKeyBindings(
  mode: WalkthroughArrowKeysMode,
): WalkthroughKeyBindings {
  return mode === 'look'
    ? {
        ...BASE_KEY_BINDINGS,
        forward: ['KeyW'],
        backward: ['KeyS'],
        lookUp: ['ArrowUp', 'PageUp'],
        lookDown: ['ArrowDown', 'PageDown'],
      }
    : mode === 'strafe'
      ? {
          ...BASE_KEY_BINDINGS,
          strafeLeft: ['KeyA', 'ArrowLeft'],
          strafeRight: ['KeyD', 'ArrowRight'],
          turnLeft: [],
          turnRight: [],
        }
      : BASE_KEY_BINDINGS;
}

const WALKABLE_NY = 0.65;
const STEP_HEIGHT = 0.3;
const STEP_DROP = 0.6;
const PLAYER_RADIUS = 0.28;
const HEAD_CLEARANCE = 0.12;
const MIN_AUTO_CROUCH_HEADROOM = 0.85;
const GLIDE_DURATION = 0.35;
const BOOKMARK_MIN_DURATION = 0.05;
const BOOKMARK_MAX_DURATION = 4;
const DEFAULT_WALK_SPEED = 1.2;
// Vertical FOV. 70° (~102° horizontal at 16:9) shows the floor ~2.4 m ahead at
// a 1.65 m eye height, so small rooms read naturally without pitching down.
const DEFAULT_WALK_FOV = 70;
const MAX_WALK_FOV = 100;
/** Extra clearance beyond `PLAYER_RADIUS` kept between a glide endpoint and walls. */
const GLIDE_WALL_MARGIN = 0.12;
/** Meters moved per wheel "notch" (100 px of `deltaY`) in walk/fly mode. */
const WHEEL_STEP_M = 0.5;
const ACCEL_RATE = 10;
const DECEL_RATE = 13;
const DEFAULT_EYE_HEIGHT = 1.65;
const MAX_PITCH_DEG = 85;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const IDENTITY_MAT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Parses a walk speed string (`"1.2"`, `"1.2m/s"`, `"3ft/s"`, `"3fps"`) into m/s. */
export function parseSpeedMps(
  raw: string | null | undefined,
  fallback = DEFAULT_WALK_SPEED,
): number {
  if (!raw) return fallback;
  const s = raw.trim().toLowerCase().replace(/\s+/g, '');
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(m\/s|mps|ft\/s|fps|km\/h|kph)?$/.exec(s);
  if (!m) return fallback;
  let val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return fallback;
  const unit = m[2];
  if (unit === 'ft/s' || unit === 'fps') val *= 0.3048;
  else if (unit === 'km/h' || unit === 'kph') val /= 3.6;
  return Math.max(0.2, Math.min(20, val));
}

function readBookmarkVec3(raw: any): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const x = raw[0], y = raw[1], z = raw[2];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  return [x, y, z];
}

function readBookmarkFiniteNum(raw: any): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function normalizeBookmark(
  raw: any,
  fallbackPos?: [number, number, number],
  fallbackName?: string,
  eyeHeight = DEFAULT_EYE_HEIGHT,
): WalkthroughBookmark | null {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? fallbackName ?? '').trim();
  if (!name) return null;
  const eyeH =
    Number.isFinite(eyeHeight) && eyeHeight > 0 ? eyeHeight : DEFAULT_EYE_HEIGHT;
  const rawPos = readBookmarkVec3(raw.position);
  const rawEyePos = readBookmarkVec3(raw.eyePosition);
  let p: [number, number, number] | null = null;
  let eyeY = 0;
  if (rawPos) {
    p = rawPos;
    eyeY = rawPos[1] + eyeH;
  } else if (rawEyePos) {
    p = [rawEyePos[0], rawEyePos[1] - eyeH, rawEyePos[2]];
    eyeY = rawEyePos[1];
  } else if (
    fallbackPos &&
    Number.isFinite(fallbackPos[0]) &&
    Number.isFinite(fallbackPos[1]) &&
    Number.isFinite(fallbackPos[2])
  ) {
    p = [fallbackPos[0], fallbackPos[1], fallbackPos[2]];
    eyeY = fallbackPos[1] + eyeH;
  }
  if (!p) return null;
  let yawDeg = readBookmarkFiniteNum(raw.yawDeg) ?? readBookmarkFiniteNum(raw.yaw);
  const rawPitch =
    readBookmarkFiniteNum(raw.pitchDeg) ?? readBookmarkFiniteNum(raw.pitch);
  let pitchDeg =
    rawPitch !== undefined
      ? Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, rawPitch))
      : undefined;
  const rawTarget = readBookmarkVec3(raw.target);
  if ((yawDeg === undefined || pitchDeg === undefined) && rawTarget) {
    const dx = rawTarget[0] - p[0];
    const dy = rawTarget[1] - eyeY;
    const dz = rawTarget[2] - p[2];
    const horiz = Math.hypot(dx, dz);
    if (dx * dx + dy * dy + dz * dz > 1e-12) {
      if (yawDeg === undefined && horiz > 1e-6) {
        const y = Math.atan2(-dx, -dz) * RAD2DEG;
        yawDeg = y === 0 ? 0 : y;
      }
      if (pitchDeg === undefined) {
        const pt = Math.max(
          -MAX_PITCH_DEG,
          Math.min(MAX_PITCH_DEG, Math.atan2(dy, horiz) * RAD2DEG),
        );
        pitchDeg = pt === 0 ? 0 : pt;
      }
    }
  }
  const bm: WalkthroughBookmark = {
    name,
    position: [p[0], p[1], p[2]],
  };
  if (rawEyePos) bm.eyePosition = [rawEyePos[0], rawEyePos[1], rawEyePos[2]];
  if (rawTarget) bm.target = [rawTarget[0], rawTarget[1], rawTarget[2]];
  if (yawDeg !== undefined) bm.yawDeg = yawDeg;
  if (pitchDeg !== undefined) bm.pitchDeg = pitchDeg;
  const rawFov = readBookmarkFiniteNum(raw.fovDeg);
  if (rawFov !== undefined) bm.fovDeg = Math.max(12, Math.min(110, rawFov));
  const rawShift = readBookmarkFiniteNum(raw.lensShift);
  if (rawShift !== undefined) bm.lensShift = Math.max(-0.35, Math.min(0.35, rawShift));
  return bm;
}

/**
 * Extracts named walkthrough camera bookmarks from glTF scene/asset `extras.bookmarks`
 * or node-level `extras.bookmark` markers.
 */
export function extractWalkthroughBookmarks(
  gltf: any,
  worldMatrices?: ReadonlyArray<ArrayLike<number>>,
  eyeHeight = DEFAULT_EYE_HEIGHT,
): WalkthroughBookmark[] {
  const out: WalkthroughBookmark[] = [];
  const seen = new Set<string>();
  const push = (bm: WalkthroughBookmark | null) => {
    if (!bm) return;
    const key = bm.name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(bm);
  };
  if (!gltf || typeof gltf !== 'object') return out;
  const activeScene = Array.isArray(gltf.scenes)
    ? gltf.scenes[gltf.scene ?? 0]
    : undefined;
  const lists = [activeScene?.extras?.bookmarks, gltf.asset?.extras?.bookmarks];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) push(normalizeBookmark(item, undefined, undefined, eyeHeight));
  }
  const nodes: any[] = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    const bMeta = nd?.extras?.bookmark;
    if (!bMeta) continue;
    const wm = worldMatrices?.[i];
    const pos: [number, number, number] = wm
      ? [wm[12], wm[13], wm[14]]
      : Array.isArray(nd.translation) && nd.translation.length >= 3
        ? [Number(nd.translation[0]), Number(nd.translation[1]), Number(nd.translation[2])]
        : [0, 0, 0];
    push(
      normalizeBookmark(
        typeof bMeta === 'object' ? bMeta : {name: nd.name || `View ${out.length + 1}`},
        pos,
        nd.name || `View ${out.length + 1}`,
        eyeHeight,
      ),
    );
  }
  return out;
}

function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  let d = ((toDeg - fromDeg + 180) % 360 + 360) % 360 - 180;
  return d;
}

/** Parses a length string (`"1.65m"`, `"165cm"`, `"1.65"`) into meters. */
export function parseLengthMeters(
  raw: string | null | undefined,
  fallback: number,
  min = 0.05,
  max = 100,
): number {
  if (!raw) return fallback;
  const s = raw.trim().toLowerCase();
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(mm|cm|m|ft|in)?$/.exec(s);
  if (!m) return fallback;
  let val = Number(m[1]);
  if (!Number.isFinite(val)) return fallback;
  const unit = m[2];
  if (unit === 'cm') val *= 0.01;
  else if (unit === 'mm') val *= 0.001;
  else if (unit === 'ft') val *= 0.3048;
  else if (unit === 'in') val *= 0.0254;
  return Math.max(min, Math.min(max, val));
}

/**
 * Parses `camera-start="x y z [yawDeg [pitchDeg]]"` (supports optional `m`/`deg`
 * suffixes and comma or whitespace separators).
 */
export function parseCameraStart(raw: string | null | undefined): {
  position: [number, number, number];
  yawDeg?: number;
  pitchDeg?: number;
} | null {
  if (!raw) return null;
  const tokens = raw
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (tokens.length < 3) return null;
  const parseNum = (t: string): number =>
    Number(t.replace(/(?:deg|rad|mm|cm|m)$/i, ''));
  const x = parseNum(tokens[0]);
  const y = parseNum(tokens[1]);
  const z = parseNum(tokens[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return null;
  }
  const res: {
    position: [number, number, number];
    yawDeg?: number;
    pitchDeg?: number;
  } = {position: [x, y, z]};
  if (tokens.length >= 4) {
    const yaw = parseNum(tokens[3]);
    if (Number.isFinite(yaw)) res.yawDeg = yaw;
  }
  if (tokens.length >= 5) {
    const pitch = parseNum(tokens[4]);
    if (Number.isFinite(pitch)) {
      res.pitchDeg = Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, pitch));
    }
  }
  return res;
}

/**
 * Computes orbit `(target, thetaDeg, phiDeg)` for `ThreeView` so `getOrbitEye`
 * lands exactly on `eye` looking in `(yawDeg, pitchDeg)` at radius `distance`.
 */
export function computeCameraPoseFromEye(
  eye: readonly [number, number, number],
  yawDeg: number,
  pitchDeg: number,
  distance: number,
): {
  target: [number, number, number];
  thetaDeg: number;
  phiDeg: number;
  distance: number;
} {
  const yaw = yawDeg * DEG2RAD;
  const pitch =
    Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, pitchDeg)) * DEG2RAD;
  const cp = Math.cos(pitch);
  const fx = -Math.sin(yaw) * cp;
  const fy = Math.sin(pitch);
  const fz = -Math.cos(yaw) * cp;
  const d = Math.max(0.05, distance);
  return {
    target: [eye[0] + fx * d, eye[1] + fy * d, eye[2] + fz * d],
    thetaDeg: yawDeg,
    phiDeg: 90 + pitch * RAD2DEG,
    distance: d,
  };
}

interface LocalBoxEntry {
  b: number[];
  len: number;
  ver: number | undefined;
}
const localBoxCache = new WeakMap<object, LocalBoxEntry>();

// ---------------------------------------------------------------------------
// Compact flat-array 8-bin SAH triangle BVH (closest-hit, stack-based query)
// Mirrors `planar-mirror-core.ts` / Rust / iOS / Android `FlatSahBvh` so
// indoor walkthrough collision over large static `Batch_*` meshes stays
// exact and sub-millisecond instead of collapsing to house-wide OBB proxies.
// ---------------------------------------------------------------------------
const WT_BVH_BINS = 8;
const WT_BVH_LEAF = 8;
const WT_BVH_MIN_TRIS = 16;
const WT_BVH_MAX_DEPTH = 28;
const WT_BVH_EPS = 1e-4;
/** Max triangles per merged static `Batch_*` primitive before default OBB fallback. */
export const DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS = 250_000;

interface WtPrimBvh {
  /** Stride-6 padded local node AABBs (empty when linear `< WT_BVH_MIN_TRIS` or `n === 0`). */
  b: Float32Array;
  /** Stride-2 node metadata: `[firstOrLeft, count]` (`count > 0` = leaf; `0` = internal). */
  m: Int32Array;
  /** Stride-9 leaf-ordered triangles: `[ax,ay,az, e1x,e1y,e1z, e2x,e2y,e2z]`. */
  t: Float32Array;
  n: number;
  pLen: number;
  iLen: number;
  pVer: number | undefined;
  iVer: number | undefined;
}

const WT_EMPTY_F32 = new Float32Array(0);
const WT_EMPTY_I32 = new Int32Array(0);
const WT_BSTK = new Int32Array(256);
const WT_SCR = new Float64Array(12);
const WT_BBOX = new Float64Array(WT_BVH_BINS * 6);
const WT_BCNT = new Int32Array(WT_BVH_BINS);
const WT_LCNT = new Int32Array(WT_BVH_BINS - 1);
const WT_LCOST = new Float64Array(WT_BVH_BINS - 1);
const WT_NSTK = new Int32Array(64);
const WT_TSTK = new Float64Array(64);
const wtBvhNoIdxCache = new WeakMap<object, WtPrimBvh>();
const wtBvhIdxCache = new WeakMap<object, WeakMap<object, WtPrimBvh>>();

function wtInitBox(a: Float64Array, o: number): void {
  a[o] = a[o + 1] = a[o + 2] = Infinity;
  a[o + 3] = a[o + 4] = a[o + 5] = -Infinity;
}
function wtGrowBox(dst: Float64Array, d: number, src: Float32Array | Float64Array, s: number): void {
  for (let k = 0; k < 3; k++) {
    const lo = src[s + k]!, hi = src[s + k + 3]!;
    if (lo < dst[d + k]!) dst[d + k] = lo;
    if (hi > dst[d + k + 3]!) dst[d + k + 3] = hi;
  }
}
function wtHalfArea(a: Float64Array, o: number): number {
  const x = Math.max(0, a[o + 3]! - a[o]!);
  const y = Math.max(0, a[o + 4]! - a[o + 1]!);
  const z = Math.max(0, a[o + 5]! - a[o + 2]!);
  return x * y + y * z + z * x;
}

function buildWtPrimBvh(
  pos: ArrayLike<number>,
  idx: ArrayLike<number> | null,
  triCap: number,
  pVer: number | undefined,
  iVer: number | undefined,
): WtPrimBvh {
  const pLen = pos.length;
  const iLen = idx ? idx.length : 0;
  const raw = new Float32Array(triCap * 9);
  const boxes = new Float32Array(triCap * 6);
  let n = 0;
  for (let k = 0; k < triCap; k++) {
    const i0 = (idx ? idx[k * 3]! : k * 3) * 3;
    const i1 = (idx ? idx[k * 3 + 1]! : k * 3 + 1) * 3;
    const i2 = (idx ? idx[k * 3 + 2]! : k * 3 + 2) * 3;
    if (i0 < 0 || i1 < 0 || i2 < 0 || i0 + 2 >= pLen || i1 + 2 >= pLen || i2 + 2 >= pLen) continue;
    const ax = pos[i0]!, ay = pos[i0 + 1]!, az = pos[i0 + 2]!;
    const bx = pos[i1]!, by = pos[i1 + 1]!, bz = pos[i1 + 2]!;
    const cx = pos[i2]!, cy = pos[i2 + 1]!, cz = pos[i2 + 2]!;
    const to = n * 9;
    raw[to] = ax; raw[to + 1] = ay; raw[to + 2] = az;
    raw[to + 3] = bx - ax; raw[to + 4] = by - ay; raw[to + 5] = bz - az;
    raw[to + 6] = cx - ax; raw[to + 7] = cy - ay; raw[to + 8] = cz - az;
    // Validate finiteness after Float32 narrowing (guards Float64/JS-array >3.4e38)
    // and bound reconstructed Float32 endpoints so edge rounding stays inside node AABBs.
    const fax = raw[to]!, fay = raw[to + 1]!, faz = raw[to + 2]!;
    const fbx = fax + raw[to + 3]!, fby = fay + raw[to + 4]!, fbz = faz + raw[to + 5]!;
    const fcx = fax + raw[to + 6]!, fcy = fay + raw[to + 7]!, fcz = faz + raw[to + 8]!;
    if (!Number.isFinite(fax + fay + faz + fbx + fby + fbz + fcx + fcy + fcz)) continue;
    const bo = n * 6;
    boxes[bo] = fax < fbx ? (fax < fcx ? fax : fcx) : (fbx < fcx ? fbx : fcx);
    boxes[bo + 1] = fay < fby ? (fay < fcy ? fay : fcy) : (fby < fcy ? fby : fcy);
    boxes[bo + 2] = faz < fbz ? (faz < fcz ? faz : fcz) : (fbz < fcz ? fbz : fcz);
    boxes[bo + 3] = fax > fbx ? (fax > fcx ? fax : fcx) : (fbx > fcx ? fbx : fcx);
    boxes[bo + 4] = fay > fby ? (fay > fcy ? fay : fcy) : (fby > fcy ? fby : fcy);
    boxes[bo + 5] = faz > fbz ? (faz > fcz ? faz : fcz) : (fbz > fcz ? fbz : fcz);
    n++;
  }
  if (n === 0) {
    return {b: WT_EMPTY_F32, m: WT_EMPTY_I32, t: WT_EMPTY_F32, n: 0, pLen, iLen, pVer, iVer};
  }
  if (n < WT_BVH_MIN_TRIS) {
    return {
      b: WT_EMPTY_F32,
      m: WT_EMPTY_I32,
      t: n === triCap ? raw : raw.subarray(0, n * 9).slice(),
      n,
      pLen,
      iLen,
      pVer,
      iVer,
    };
  }
  const ord = new Uint32Array(n);
  for (let i = 0; i < n; i++) ord[i] = i;
  const maxN = n * 2;
  const b = new Float32Array(maxN * 6);
  const m = new Int32Array(maxN * 2);
  let nc = 1, sp = 0;
  WT_BSTK[sp++] = 0; WT_BSTK[sp++] = 0; WT_BSTK[sp++] = n; WT_BSTK[sp++] = 0;
  while (sp > 0) {
    const dep = WT_BSTK[--sp]!, len = WT_BSTK[--sp]!, st = WT_BSTK[--sp]!, ni = WT_BSTK[--sp]!;
    const end = st + len;
    wtInitBox(WT_SCR, 0);
    wtInitBox(WT_SCR, 6);
    for (let i = st; i < end; i++) {
      const o = ord[i]! * 6;
      wtGrowBox(WT_SCR, 0, boxes, o);
      for (let a = 0; a < 3; a++) {
        const c = 0.5 * (boxes[o + a]! + boxes[o + a + 3]!);
        if (c < WT_SCR[6 + a]!) WT_SCR[6 + a] = c;
        if (c > WT_SCR[9 + a]!) WT_SCR[9 + a] = c;
      }
    }
    for (let a = 0; a < 3; a++) {
      const lo = WT_SCR[a]!, hi = WT_SCR[a + 3]!;
      const pad = Math.max(WT_BVH_EPS, Math.max(Math.abs(lo), Math.abs(hi)) * 2e-7);
      b[ni * 6 + a] = lo - pad;
      b[ni * 6 + a + 3] = hi + pad;
    }
    if (len <= WT_BVH_LEAF || dep >= WT_BVH_MAX_DEPTH || nc + 2 > maxN) {
      m[ni * 2] = st; m[ni * 2 + 1] = len;
      continue;
    }
    let bAxis = -1, bSplit = 0, bCost = Infinity, bMin = 0, bScale = 0;
    for (let a = 0; a < 3; a++) {
      const cMin = WT_SCR[6 + a]!, ext = WT_SCR[9 + a]! - cMin;
      if (!(ext > 1e-7)) continue;
      const sc = WT_BVH_BINS / ext;
      for (let k = 0; k < WT_BVH_BINS; k++) { WT_BCNT[k] = 0; wtInitBox(WT_BBOX, k * 6); }
      for (let i = st; i < end; i++) {
        const o = ord[i]! * 6;
        const bi = Math.max(0, Math.min(WT_BVH_BINS - 1, ((0.5 * (boxes[o + a]! + boxes[o + a + 3]!) - cMin) * sc) | 0));
        WT_BCNT[bi]!++;
        wtGrowBox(WT_BBOX, bi * 6, boxes, o);
      }
      wtInitBox(WT_SCR, 0);
      let cnt = 0;
      for (let s = 0; s < WT_BVH_BINS - 1; s++) {
        if (WT_BCNT[s]! > 0) { cnt += WT_BCNT[s]!; wtGrowBox(WT_SCR, 0, WT_BBOX, s * 6); }
        WT_LCNT[s] = cnt;
        WT_LCOST[s] = cnt > 0 ? wtHalfArea(WT_SCR, 0) * cnt : 0;
      }
      wtInitBox(WT_SCR, 0);
      cnt = 0;
      for (let s = WT_BVH_BINS - 1; s >= 1; s--) {
        if (WT_BCNT[s]! > 0) { cnt += WT_BCNT[s]!; wtGrowBox(WT_SCR, 0, WT_BBOX, s * 6); }
        if (WT_LCNT[s - 1]! > 0 && cnt > 0) {
          const cost = WT_LCOST[s - 1]! + wtHalfArea(WT_SCR, 0) * cnt;
          if (cost < bCost) { bCost = cost; bAxis = a; bSplit = s - 1; bMin = cMin; bScale = sc; }
        }
      }
    }
    let mid = st;
    if (bAxis >= 0) {
      let i = st, j = end - 1;
      while (i <= j) {
        const id = ord[i]!, o = id * 6;
        const bi = Math.max(0, Math.min(WT_BVH_BINS - 1, ((0.5 * (boxes[o + bAxis]! + boxes[o + bAxis + 3]!) - bMin) * bScale) | 0));
        if (bi <= bSplit) i++;
        else { ord[i] = ord[j]!; ord[j--] = id; }
      }
      mid = i;
    }
    if (mid <= st || mid >= end) { m[ni * 2] = st; m[ni * 2 + 1] = len; continue; }
    const l = nc; nc += 2;
    m[ni * 2] = l; m[ni * 2 + 1] = 0;
    WT_BSTK[sp++] = l + 1; WT_BSTK[sp++] = mid; WT_BSTK[sp++] = end - mid; WT_BSTK[sp++] = dep + 1;
    WT_BSTK[sp++] = l; WT_BSTK[sp++] = st; WT_BSTK[sp++] = mid - st; WT_BSTK[sp++] = dep + 1;
  }
  const t = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const s = ord[i]! * 9, d = i * 9;
    t[d] = raw[s]!; t[d + 1] = raw[s + 1]!; t[d + 2] = raw[s + 2]!;
    t[d + 3] = raw[s + 3]!; t[d + 4] = raw[s + 4]!; t[d + 5] = raw[s + 5]!;
    t[d + 6] = raw[s + 6]!; t[d + 7] = raw[s + 7]!; t[d + 8] = raw[s + 8]!;
  }
  return {b: b.slice(0, nc * 6), m: m.slice(0, nc * 2), t, n, pLen, iLen, pVer, iVer};
}

function getWalkthroughPrimBvh(
  posKey: object,
  idxKey: object | null,
  pos: ArrayLike<number>,
  idx: ArrayLike<number> | null,
  triCap: number,
  pVer: number | undefined,
  iVer: number | undefined,
): WtPrimBvh {
  const iLen = idx ? idx.length : 0;
  let cached: WtPrimBvh | undefined;
  let sub: WeakMap<object, WtPrimBvh> | undefined;
  if (idxKey) {
    sub = wtBvhIdxCache.get(posKey);
    cached = sub?.get(idxKey);
  } else {
    cached = wtBvhNoIdxCache.get(posKey);
  }
  if (
    cached &&
    cached.pLen === pos.length &&
    cached.iLen === iLen &&
    cached.pVer === pVer &&
    cached.iVer === iVer
  ) {
    return cached;
  }
  const built = buildWtPrimBvh(pos, idx, triCap, pVer, iVer);
  if (idxKey) {
    if (!sub) {
      sub = new WeakMap();
      wtBvhIdxCache.set(posKey, sub);
    }
    sub.set(idxKey, built);
  } else {
    wtBvhNoIdxCache.set(posKey, built);
  }
  return built;
}

/** NaN-free ray-AABB slab test returning entry `t` in `[1e-5, far]` or `Infinity`. */
function wtRayAabbT(
  b: Float32Array,
  o: number,
  ox: number, oy: number, oz: number,
  ix: number, iy: number, iz: number,
  far: number,
): number {
  let lo = 1e-5, hi = far;
  const mn0 = b[o]!, mx0 = b[o + 3]!;
  if (ix !== 0) {
    const a = (mn0 - ox) * ix, c = (mx0 - ox) * ix;
    const sl = a < c ? a : c, sh = a > c ? a : c;
    if (sl > lo) lo = sl;
    if (sh < hi) hi = sh;
    if (lo > hi) return Infinity;
  } else if (ox < mn0 || ox > mx0) return Infinity;
  const mn1 = b[o + 1]!, mx1 = b[o + 4]!;
  if (iy !== 0) {
    const a = (mn1 - oy) * iy, c = (mx1 - oy) * iy;
    const sl = a < c ? a : c, sh = a > c ? a : c;
    if (sl > lo) lo = sl;
    if (sh < hi) hi = sh;
    if (lo > hi) return Infinity;
  } else if (oy < mn1 || oy > mx1) return Infinity;
  const mn2 = b[o + 2]!, mx2 = b[o + 5]!;
  if (iz !== 0) {
    const a = (mn2 - oz) * iz, c = (mx2 - oz) * iz;
    const sl = a < c ? a : c, sh = a > c ? a : c;
    if (sl > lo) lo = sl;
    if (sh < hi) hi = sh;
    if (lo > hi) return Infinity;
  } else if (oz < mn2 || oz > mx2) return Infinity;
  return lo <= hi ? lo : Infinity;
}

interface WtRayCand {
  t: number;
  mesh: any;
  mIdx: number;
  name: string;
  navHint: unknown;
  pos: ArrayLike<number> & object;
  idx: (ArrayLike<number> & object) | null;
  posKey: object;
  idxKey: object | null;
  pVer: number | undefined;
  iVer: number | undefined;
  localBox: number[];
  triCount: number;
  mode: 0 | 1 | 2; // 0 = exact tri, 1 = box, 2 = capsule
  instId: number | undefined;
  wm: ArrayLike<number>;
  wmOff: number; // >= 0 when stored in _wtInstWmPool
}
let _wtInstWmPool = new Float32Array(256);

function resolvePrimitivePositions(mesh: any, prim: any): ArrayLike<number> | null {
  const pos = prim?.positions;
  const geom = mesh?.object3d?.geometry;
  const posAttr = geom?.getAttribute?.('position') ?? geom?.attributes?.position;
  if (posAttr) {
    const raw = posAttr.array ?? posAttr.data?.array;
    const isSinglePrim = !Array.isArray(mesh?.primitives) || mesh.primitives.length === 1;
    const matchesAttr = pos ? pos === raw : isSinglePrim;
    const expectedLen = Number(posAttr.count ?? 0) * Number(posAttr.itemSize ?? 3);
    const isF32 = raw instanceof Float32Array;
    if (
      matchesAttr &&
      (posAttr.normalized ||
        posAttr.isInterleavedBufferAttribute ||
        posAttr.isFloat16BufferAttribute ||
        !isF32 ||
        (expectedLen > 0 && raw.length !== expectedLen))
    ) {
      return decodeBufferAttributeToFloat32(posAttr);
    }
  }
  return pos ?? null;
}

function resolvePrimitiveIndices(mesh: any, prim: any): ArrayLike<number> | null {
  const idx = prim?.indices;
  const geom = mesh?.object3d?.geometry;
  const idxAttr = geom?.getIndex?.() ?? geom?.index;
  if (idxAttr) {
    const raw = idxAttr.array ?? idxAttr.data?.array;
    const isSinglePrim = !Array.isArray(mesh?.primitives) || mesh.primitives.length === 1;
    const matchesAttr = idx ? idx === raw : isSinglePrim;
    const count = Number(idxAttr.count ?? raw?.length ?? 0);
    if (
      matchesAttr &&
      (idxAttr.isInterleavedBufferAttribute || !raw || raw.length !== count)
    ) {
      return decodeIndexAttribute(idxAttr);
    }
  }
  return idx ?? null;
}

const emptyBox = (): number[] => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

function getAttrCacheMeta(
  mesh: any,
  prim: any,
  kind: 'position' | 'index',
  fallback: object,
): {key: object; ver: number | undefined} {
  const geom = mesh?.object3d?.geometry;
  const attr = kind === 'position'
    ? (geom?.getAttribute?.('position') ?? geom?.attributes?.position)
    : (geom?.getIndex?.() ?? geom?.index);
  if (!attr) return {key: fallback, ver: undefined};
  const raw = attr.array ?? attr.data?.array;
  const pArr = kind === 'position' ? prim?.positions : prim?.indices;
  const isSingle = !Array.isArray(mesh?.primitives) || mesh.primitives.length === 1;
  if (!(pArr ? pArr === raw : isSingle)) return {key: fallback, ver: undefined};
  const ver =
    typeof attr.version === 'number'
      ? attr.version
      : typeof attr.data?.version === 'number'
        ? attr.data.version
        : undefined;
  // Key on the stable BufferAttribute / raw backing array so oversized attributes
  // returning fresh `.subarray()` views still hit the WeakMap cache.
  return {key: (raw && typeof raw === 'object' ? raw : attr) as object, ver};
}

function getLocalBox(pos: ArrayLike<number> & object, ver?: number, cacheKey: object = pos): number[] {
  const cur = localBoxCache.get(cacheKey);
  if (cur && cur.len === pos.length && cur.ver === ver) return cur.b;
  const b = emptyBox();
  for (let i = 0; i + 2 < pos.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = pos[i + a]!;
      if (!Number.isFinite(v)) continue;
      if (v < b[a]!) b[a] = v;
      if (v > b[a + 3]!) b[a + 3] = v;
    }
  }
  localBoxCache.set(cacheKey, {b, len: pos.length, ver});
  return b;
}

function getMeshWorldMatrix(mesh: any, viewer?: any): ArrayLike<number> {
  if (
    viewer &&
    Array.isArray(viewer.worldMatrices) &&
    typeof mesh?.nodeIndex === 'number' &&
    mesh.nodeIndex >= 0 &&
    mesh.nodeIndex < viewer.worldMatrices.length &&
    viewer.worldMatrices[mesh.nodeIndex]
  ) {
    return viewer.worldMatrices[mesh.nodeIndex];
  }
  return mesh?.transform ?? mesh?.worldMatrix ?? IDENTITY_MAT;
}

/**
 * Returns the per-instance local matrices of an instanced mesh record
 * (`EXT_mesh_gpu_instancing` → `THREE.InstancedMesh`), or `null` when the mesh
 * is not instanced. Reads the live `instanceMatrix` so animated/edited
 * instances stay in sync.
 */
function getMeshInstanceMatrices(
  mesh: any,
): {array: ArrayLike<number>; count: number; version: number | undefined} | null {
  const obj = entryMeshes(mesh)[0];
  const im = obj?.isInstancedMesh ? obj.instanceMatrix : null;
  const arr: ArrayLike<number> | undefined = im?.array ?? mesh?.instanceMatrices;
  if (!arr || arr.length < 16) return null;
  const max = (arr.length / 16) | 0;
  const rawCount = im?.array ? obj.count : mesh.instanceCount;
  const count = Math.max(0, Math.min(max, typeof rawCount === 'number' ? rawCount : max));
  return count > 0
    ? {array: arr, count, version: typeof im?.version === 'number' ? im.version : undefined}
    : null;
}

const instUnionBoxCache = new WeakMap<object, {a: unknown; k: string; b: number[]}>();

function expandAffineBox(out: number[], b: readonly number[], m: ArrayLike<number>, o: number): void {
  for (let a = 0; a < 3; a++) {
    let w = m[o + 12 + a], r = 0;
    for (let j = 0; j < 3; j++) {
      const mv = m[o + j * 4 + a];
      w += mv * (b[j] + b[j + 3]) * 0.5;
      r += Math.abs(mv) * (b[j + 3] - b[j]) * 0.5;
    }
    if (w - r < out[a]) out[a] = w - r;
    if (w + r > out[a + 3]) out[a + 3] = w + r;
  }
}

const _worldAabbScratch = [0, 0, 0, 0, 0, 0];

const isOffAttr = (s: string): boolean => s === 'false' || s === 'off' || s === '0';

function getInstancedUnionLocalBox(
  arr: ArrayLike<number>,
  count: number,
  version: number | undefined,
  lb: readonly number[],
): number[] {
  const k = `${count}|${version ?? [0, (count >> 1) * 16, (count - 1) * 16].map((i) => [0, 5, 10, 12, 13, 14].map((j) => arr[i + j]))}`;
  const hit = instUnionBoxCache.get(lb as object);
  if (hit && hit.a === arr && hit.k === k) return hit.b;
  const b = emptyBox();
  for (let i = 0; i < count; i++) expandAffineBox(b, lb, arr, i * 16);
  instUnionBoxCache.set(lb as object, {a: arr, k, b});
  return b;
}

const isViewerAnimating = (v: any): boolean =>
  Boolean(v?.playingAnimation || v?.hasRunningClampedAnim?.() || (v?.isAnimationPaused && !v.isAnimationPaused()));

/** out = a × b[off..off+16] for column-major affine matrices. */
function mulAffineMat4(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  off: number,
  out: Float32Array,
): Float32Array {
  for (let c = 0; c < 4; c++) {
    const b0 = b[off + c * 4];
    const b1 = b[off + c * 4 + 1];
    const b2 = b[off + c * 4 + 2];
    const b3 = b[off + c * 4 + 3];
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
    }
  }
  return out;
}

/**
 * Sign applied to pointer deltas for walk/fly mouse-look: `-1` for FPS
 * (Pointer Lock, or `drag-look="fps"`), `+1` for grab-drag (default for
 * click/touch drags).
 */
export function walkthroughLookSign(
  pointerLocked: boolean,
  dragLook?: string | null,
): 1 | -1 {
  if (pointerLocked) return -1;
  return String(dragLook ?? '').trim().toLowerCase() === 'fps' ? -1 : 1;
}

function transformPointMat4(
  m: ArrayLike<number>,
  p: readonly [number, number, number],
): [number, number, number] {
  const x = p[0],
    y = p[1],
    z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function invertAffineMat4Point(
  m: ArrayLike<number>,
  p: readonly [number, number, number],
): [number, number, number] | null {
  const tx = p[0] - m[12],
    ty = p[1] - m[13],
    tz = p[2] - m[14];
  if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) return null;
  const a00 = m[0],
    a01 = m[4],
    a02 = m[8];
  const a10 = m[1],
    a11 = m[5],
    a12 = m[9];
  const a20 = m[2],
    a21 = m[6],
    a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = a12 * a20 - a10 * a22;
  const c02 = a10 * a21 - a11 * a20;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-24) return null;
  const inv = 1 / det;
  if (!Number.isFinite(inv)) return null;
  const c10 = a02 * a21 - a01 * a22;
  const c11 = a00 * a22 - a02 * a20;
  const c12 = a01 * a20 - a00 * a21;
  const c20 = a01 * a12 - a02 * a11;
  const c21 = a02 * a10 - a00 * a12;
  const c22 = a00 * a11 - a01 * a10;
  return [
    (c00 * tx + c10 * ty + c20 * tz) * inv,
    (c01 * tx + c11 * ty + c21 * tz) * inv,
    (c02 * tx + c12 * ty + c22 * tz) * inv,
  ];
}

function rayWorldAabbT(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  b: readonly number[],
  m: ArrayLike<number>,
): number {
  const wb = _worldAabbScratch;
  wb[0] = wb[1] = wb[2] = Infinity;
  wb[3] = wb[4] = wb[5] = -Infinity;
  expandAffineBox(wb, b, m, 0);
  if (!(wb[0]! <= wb[3]! && wb[1]! <= wb[4]! && wb[2]! <= wb[5]!)) return Infinity;
  let tMin = 0, tMax = maxDist;
  for (let a = 0; a < 3; a++) {
    const o = a === 0 ? ox : a === 1 ? oy : oz;
    const d = a === 0 ? dx : a === 1 ? dy : dz;
    const mn = wb[a]! - 1e-5, mx = wb[a + 3]! + 1e-5;
    if (Math.abs(d) < 1e-30) {
      if (o < mn || o > mx) return Infinity;
      continue;
    }
    const inv = 1 / d;
    let t0 = (mn - o) * inv, t1 = (mx - o) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return Infinity;
  }
  return tMin <= tMax ? tMin : Infinity;
}

function rayHitsWorldAabb(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  b: readonly number[],
  m: ArrayLike<number>,
): boolean {
  return rayWorldAabbT(ox, oy, oz, dx, dy, dz, maxDist, b, m) !== Infinity;
}

/**
 * Default per-primitive triangle threshold above which untagged meshes
 * automatically collide against their oriented bounding box (OBB) instead of
 * scanning tens of thousands of triangles per step. Explicit `collider: true`
 * always forces exact triangle collision.
 */
export const DEFAULT_COLLISION_MAX_MESH_TRIS = 10_000;

function normalizeColliderMode(
  raw: unknown,
): boolean | 'box' | 'capsule' | 'only' | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim().toLowerCase();
  if (s === 'false' || s === 'none' || s === 'off') return false;
  if (s === 'true' || s === 'mesh') return true;
  if (s === 'box' || s === 'obb') return 'box';
  if (s === 'capsule') return 'capsule';
  if (s === 'only' || s === 'proxy' || s === 'invisible') return 'only';
  return undefined;
}

/**
 * Computes the inverse-transpose normal transform (cofactor 3x3) and
 * transforms a world ray `(origin, dir)` into a mesh's local space.
 * Because `m` is affine, parametric `t` along `(lo, ld)` equals world distance.
 */
function worldRayToLocal(
  m: ArrayLike<number>,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
): {
  lo: [number, number, number];
  ld: [number, number, number];
  cof: [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
} | null {
  if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) return null;
  const a00 = m[0],
    a01 = m[4],
    a02 = m[8];
  const a10 = m[1],
    a11 = m[5],
    a12 = m[9];
  const a20 = m[2],
    a21 = m[6],
    a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = a12 * a20 - a10 * a22;
  const c02 = a10 * a21 - a11 * a20;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-24) return null;
  const inv = 1 / det;
  if (!Number.isFinite(inv)) return null;
  const c10 = a02 * a21 - a01 * a22;
  const c11 = a00 * a22 - a02 * a20;
  const c12 = a01 * a20 - a00 * a21;
  const c20 = a01 * a12 - a02 * a11;
  const c21 = a02 * a10 - a00 * a12;
  const c22 = a00 * a11 - a01 * a10;

  const tx = ox - m[12],
    ty = oy - m[13],
    tz = oz - m[14];
  return {
    lo: [
      (c00 * tx + c10 * ty + c20 * tz) * inv,
      (c01 * tx + c11 * ty + c21 * tz) * inv,
      (c02 * tx + c12 * ty + c22 * tz) * inv,
    ],
    ld: [
      (c00 * dx + c10 * dy + c20 * dz) * inv,
      (c01 * dx + c11 * dy + c21 * dz) * inv,
      (c02 * dx + c12 * dy + c22 * dz) * inv,
    ],
    // Cofactor matrix (column-major of M^-T up to sign of det) transforms local normals -> world normals.
    cof: [c00, c01, c02, c10, c11, c12, c20, c21, c22],
  };
}

function localNormalToWorld(
  cof: readonly number[],
  lnx: number,
  lny: number,
  lnz: number,
  dx: number,
  dy: number,
  dz: number,
): [number, number, number] {
  let nx = cof[0] * lnx + cof[1] * lny + cof[2] * lnz;
  let ny = cof[3] * lnx + cof[4] * lny + cof[5] * lnz;
  let nz = cof[6] * lnx + cof[7] * lny + cof[8] * lnz;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl;
  ny /= nl;
  nz /= nl;
  if (nx * dx + ny * dy + nz * dz > 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  return [nx, ny, nz];
}

function intersectLocalBox(
  lo: readonly [number, number, number],
  ld: readonly [number, number, number],
  b: readonly number[],
  maxT: number,
): {t: number; normal: [number, number, number]} | null {
  let tMin = -Infinity;
  let tMax = maxT;
  let hitAxis = -1;
  let hitSign = 1;
  let exitAxis = -1;
  let exitSign = 1;

  for (let axis = 0; axis < 3; axis++) {
    const o = lo[axis];
    const d = ld[axis];
    const mn = b[axis];
    const mx = b[axis + 3];
    if (Math.abs(d) < 1e-12) {
      if (o < mn - 1e-5 || o > mx + 1e-5) return null;
      continue;
    }
    let t0 = (mn - o) / d;
    let t1 = (mx - o) / d;
    let s0 = -1;
    let s1 = 1;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
      s0 = 1;
      s1 = -1;
    }
    if (t0 > tMin) {
      tMin = t0;
      hitAxis = axis;
      hitSign = s0;
    }
    if (t1 < tMax) {
      tMax = t1;
      exitAxis = axis;
      exitSign = s1;
    }
    if (tMin > tMax) return null;
  }

  let t = tMin;
  let ax = hitAxis;
  let sg = hitSign;
  if (t <= 1e-5) {
    t = tMax;
    ax = exitAxis;
    sg = exitSign;
  }
  if (t <= 1e-5 || t >= maxT || ax < 0) return null;
  const n: [number, number, number] = [0, 0, 0];
  n[ax] = sg;
  return {t, normal: n};
}

function intersectLocalCapsule(
  lo: readonly [number, number, number],
  ld: readonly [number, number, number],
  b: readonly number[],
  maxT: number,
): {t: number; normal: [number, number, number]} | null {
  const cx = (b[0] + b[3]) * 0.5;
  const cz = (b[2] + b[5]) * 0.5;
  const r = Math.max(1e-4, 0.5 * Math.max(b[3] - b[0], b[5] - b[2]));
  const spanY = b[4] - b[1];
  const y0 = spanY <= 2 * r ? (b[1] + b[4]) * 0.5 : b[1] + r;
  const y1 = spanY <= 2 * r ? y0 : b[4] - r;

  let bestT = maxT;
  let bestN: [number, number, number] | null = null;

  const testSphere = (cy: number) => {
    const ox = lo[0] - cx;
    const oy = lo[1] - cy;
    const oz = lo[2] - cz;
    const a = ld[0] * ld[0] + ld[1] * ld[1] + ld[2] * ld[2];
    if (a < 1e-12) return;
    const halfB = ox * ld[0] + oy * ld[1] + oz * ld[2];
    const c = ox * ox + oy * oy + oz * oz - r * r;
    const disc = halfB * halfB - a * c;
    if (disc < 0) return;
    const sd = Math.sqrt(disc);
    let t = (-halfB - sd) / a;
    if (t <= 1e-5) t = (-halfB + sd) / a;
    if (t <= 1e-5 || t >= bestT) return;
    bestT = t;
    bestN = [ox + ld[0] * t, oy + ld[1] * t, oz + ld[2] * t];
  };

  if (y1 > y0 + 1e-5) {
    // Finite vertical cylinder along Y in [y0, y1]
    const ox = lo[0] - cx;
    const oz = lo[2] - cz;
    const a = ld[0] * ld[0] + ld[2] * ld[2];
    if (a > 1e-12) {
      const halfB = ox * ld[0] + oz * ld[2];
      const c = ox * ox + oz * oz - r * r;
      const disc = halfB * halfB - a * c;
      if (disc >= 0) {
        const sd = Math.sqrt(disc);
        for (const cand of [(-halfB - sd) / a, (-halfB + sd) / a]) {
          if (cand <= 1e-5 || cand >= bestT) continue;
          const hy = lo[1] + ld[1] * cand;
          if (hy >= y0 && hy <= y1) {
            bestT = cand;
            bestN = [ox + ld[0] * cand, 0, oz + ld[2] * cand];
            break;
          }
        }
      }
    }
    testSphere(y0);
    testSphere(y1);
  } else {
    testSphere(y0);
  }

  return bestN ? {t: bestT, normal: bestN} : null;
}

function resolveCollisionMaxMeshTris(viewer?: any): {limit: number; explicit: boolean} {
  const direct = viewer?.collisionMaxMeshTris;
  if (typeof direct === 'number' && Number.isFinite(direct)) {
    return {limit: direct <= 0 ? Infinity : direct, explicit: true};
  }
  const host = viewer
    ? (viewerToHost.get(viewer) ?? viewer.container)
    : undefined;
  const rawAttr = host?.getAttribute?.('collision-max-mesh-tris');
  if (rawAttr != null && rawAttr.trim() !== '') {
    const n = Number(rawAttr);
    if (Number.isFinite(n)) return {limit: n <= 0 ? Infinity : n, explicit: true};
  }
  return {limit: DEFAULT_COLLISION_MAX_MESH_TRIS, explicit: false};
}

type NavHint = boolean | 'walkable' | 'blocked';

const own = (o: unknown, k: string): unknown =>
  o &&
  typeof o === 'object' &&
  !Array.isArray(o) &&
  Object.prototype.hasOwnProperty.call(o, k)
    ? (o as Record<string, unknown>)[k]
    : undefined;

const navLeaf = (v: unknown): NavHint | undefined => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'walkable' || s === 'blocked') return s;
  }
  return undefined;
};

const navVal = (v: unknown): NavHint | undefined =>
  navLeaf(v) ?? navLeaf(own(v, 'mode'));

const navPair = (o: unknown): NavHint | undefined =>
  navVal(own(o, 'walkable')) ?? navVal(own(o, 'navigable'));

const isWalkableNav = (h: NavHint | undefined): boolean =>
  h === true || h === 'walkable';

function extractNavHintFromMeta(meta: unknown): NavHint | undefined {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const xr = own(meta, 'xr');
  return (
    navVal(own(meta, 'walkable')) ??
    navPair(xr) ??
    navVal(own(meta, 'navigable')) ??
    navPair(own(xr, 'walkthrough')) ??
    navPair(own(meta, 'walkthrough'))
  );
}

function walkNodeNav(
  start: number,
  gltf: any,
  leafMesh?: any,
): NavHint | undefined {
  const nodes = Array.isArray(gltf?.nodes) ? gltf.nodes : null;
  if (!nodes || start < 0 || start >= nodes.length) return undefined;
  const pm = getInteractivityIndex(gltf).parentMap;
  for (let cur = start, g = 0; cur >= 0 && cur < nodes.length && g < 64; g++) {
    const nd = nodes[cur];
    const sc = own(own(nd, 'extensions'), 'ANDROID_xr_scenecore');
    const mi = own(nd, 'mesh');
    const h =
      extractNavHintFromMeta(own(nd, 'extras')) ??
      navVal(own(sc, 'navigable')) ??
      navVal(own(sc, 'walkable')) ??
      (typeof mi === 'number' && Array.isArray(gltf?.meshes)
        ? extractNavHintFromMeta(own(gltf.meshes[mi], 'extras'))
        : undefined) ??
      (g === 0 && leafMesh
        ? (extractNavHintFromMeta(leafMesh.extras) ??
            extractNavHintFromMeta(leafMesh.userData))
        : undefined);
    if (h !== undefined) return h;
    cur = cur < pm.length ? pm[cur] : -1;
  }
  return undefined;
}

/**
 * Resolves the canonical walkable/navigable hint for a mesh/node with exact
 * precedence (`node.extras.*` > `ANDROID_xr_scenecore` > `mesh.extras.*`) and
 * cycle-safe ancestor inheritance (child wins over parent, up to 64 hops).
 */
export function resolveMeshNavHint(
  mesh: any,
  gltf?: any,
  nodeIndex?: number,
): NavHint | undefined {
  const nIdx =
    typeof nodeIndex === 'number' && nodeIndex >= 0
      ? nodeIndex
      : typeof mesh?.nodeIndex === 'number'
        ? mesh.nodeIndex
        : -1;
  return nIdx >= 0 && Array.isArray(gltf?.nodes) && nIdx < gltf.nodes.length
    ? walkNodeNav(nIdx, gltf, mesh)
    : (extractNavHintFromMeta(mesh?.extras) ??
        extractNavHintFromMeta(mesh?.userData));
}

const explicitWalkableCache = new WeakMap<
  object,
  {g: unknown; m: unknown; mc: number; nc: number; v: boolean}
>();

/**
 * Returns `true` when any mesh or glTF node in the loaded scene explicitly opts
 * in as walkable (including ancestor inheritance). Weakly cached on `viewer`.
 */
export function sceneHasExplicitWalkable(viewer: any): boolean {
  if (!viewer || typeof viewer !== 'object') return false;
  const g = viewer.gltf;
  const m = Array.isArray(viewer.meshes) ? viewer.meshes : null;
  const nodes = Array.isArray(g?.nodes) ? g.nodes : null;
  const mc = m ? m.length : 0;
  const nc = nodes ? nodes.length : 0;
  const c = explicitWalkableCache.get(viewer);
  if (c && c.g === g && c.m === m && c.mc === mc && c.nc === nc) return c.v;
  let v = false;
  for (let i = 0; m && i < mc; i++) {
    const it = m[i];
    if (it && !it.isPluginMesh && !String(it.name ?? '').startsWith('__') && isWalkableNav(resolveMeshNavHint(it, g))) {
      v = true;
      break;
    }
  }
  for (let i = 0; !v && nodes && i < nc; i++) {
    const nd = nodes[i];
    if (!nd || String(nd.name ?? '').startsWith('__')) continue;
    const ch = own(nd, 'children');
    if (typeof own(nd, 'mesh') !== 'number' && Array.isArray(ch) && ch.length > 0) continue;
    if (isWalkableNav(walkNodeNav(i, g))) {
      v = true;
      break;
    }
  }
  explicitWalkableCache.set(viewer, {g, m, mc, nc, v});
  return v;
}

/**
 * Determines whether a screen-ray hit qualifies as a walkable glide / hover
 * target. Blocked surfaces are always rejected; in scenes with any explicit
 * walkable tag, only tagged surfaces (`ny > 0.25`) qualify; untagged scenes
 * fall back to `ny > WALKABLE_NY`.
 */
export function isWalkableSurfaceForGlide(
  hit: any,
  meshObj: any,
  viewer: any,
): boolean {
  const ny = Array.isArray(hit?.normal) ? hit.normal[1] : NaN;
  if (typeof ny !== 'number' || !Number.isFinite(ny)) return false;
  const nav =
    typeof hit.modelIndex === 'number' && hit.modelIndex > 0
      ? (extractNavHintFromMeta(hit.extras) ??
          (meshObj?.userData?.__tlModelIndex === hit.modelIndex
            ? (extractNavHintFromMeta(meshObj.extras) ??
                extractNavHintFromMeta(meshObj.userData))
            : undefined))
      : (resolveMeshNavHint(
          meshObj,
          viewer?.gltf,
          typeof hit.nodeIndex === 'number' ? hit.nodeIndex : meshObj?.nodeIndex,
        ) ?? extractNavHintFromMeta(hit.extras));
  if (nav === false || nav === 'blocked') return false;
  return sceneHasExplicitWalkable(viewer)
    ? isWalkableNav(nav) && ny > 0.25
    : ny > WALKABLE_NY;
}

/**
 * Pure-math raycast against `ThreeView` `meshes` (respecting live animated
 * transforms, `visible`, `isPluginMesh`, `userData.xr.collider` proxy modes
 * (`false`, `'box'`, `'capsule'`, `'only'`, `true`), auto-OBB safeguard for
 * dense untagged props, lazy flat-array 8-bin SAH closest-hit triangle BVH
 * with exact collision on merged static `Batch_*` meshes, and
 * `userData.xr.navigable`).
 */
const WT_PRECHECK_BOX: number[] = [0, 0, 0, 0, 0, 0];

function readBox3IfFinite(box: any): number[] | null {
  if (!box || !box.min || !box.max) return null;
  const x0 = box.min.x, y0 = box.min.y, z0 = box.min.z;
  const x1 = box.max.x, y1 = box.max.y, z1 = box.max.z;
  if (
    !Number.isFinite(x0 + y0 + z0 + x1 + y1 + z1) ||
    x0 > x1 ||
    y0 > y1 ||
    z0 > z1
  ) {
    return null;
  }
  WT_PRECHECK_BOX[0] = x0;
  WT_PRECHECK_BOX[1] = y0;
  WT_PRECHECK_BOX[2] = z0;
  WT_PRECHECK_BOX[3] = x1;
  WT_PRECHECK_BOX[4] = y1;
  WT_PRECHECK_BOX[5] = z1;
  return WT_PRECHECK_BOX;
}

function isIdentityMat4(m: ArrayLike<number> | null | undefined): boolean {
  if (!m || m.length < 16) return true;
  for (let i = 0; i < 16; i++) {
    if (Math.abs(m[i]! - (i % 5 === 0 ? 1 : 0)) > 1e-6) return false;
  }
  return true;
}

/** Returns Three.js material side for picking (`0`=FrontSide, `1`=BackSide, `2`=DoubleSide). */
function pickMaterialSide(mesh: any): number {
  const mats = entryMeshes(mesh).flatMap((m) => m.material ?? []);
  if (mats.length === 0) return 2;
  const mat = mats.length > 1 ? mats : mats[0];
  if (Array.isArray(mat)) return mat.some((m) => m && m.side === 2) ? 2 : (mat[0]?.side ?? 0);
  return typeof mat.side === 'number' ? mat.side : 2;
}

function isObject3dTreeVisible(obj: any): boolean {
  for (let cur = obj; cur; cur = cur.parent) {
    if (cur.visible === false) return false;
  }
  return true;
}

export function raycastWalkthroughScene(
  meshes: ReadonlyArray<any>,
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  maxDist: number,
  filter?: 'walkable' | 'wall' | 'solid' | 'all' | 'pick',
  viewer?: any,
): WalkthroughRayHit | null {
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];
  const dLen = Math.hypot(dir[0], dir[1], dir[2]);
  if (
    !Number.isFinite(ox + oy + oz) ||
    !Number.isFinite(dLen) ||
    !(dLen >= 1e-9) ||
    !(maxDist > 1e-5) ||
    !Array.isArray(meshes) ||
    meshes.length === 0
  ) {
    return null;
  }
  const dx = dir[0] / dLen;
  const dy = dir[1] / dLen;
  const dz = dir[2] / dLen;
  const {limit: maxMeshTris, explicit: explicitMaxTris} = resolveCollisionMaxMeshTris(viewer);

  let best: WalkthroughRayHit | null = null;
  let bestT = maxDist;
  let curInstanceId: number | undefined;
  const instWmScratch = new Float32Array(16);
  const cands: WtRayCand[] = [];
  let instPoolUsed = 0;

  const considerHit = (
    dist: number,
    nx: number,
    ny: number,
    nz: number,
    navHint: unknown,
    name: string,
    mIdx: number,
    mesh: any,
  ) => {
    const isWalkable =
      navHint === true || navHint === 'walkable'
        ? ny > 0.25
        : navHint === false || navHint === 'blocked'
          ? false
          : ny > WALKABLE_NY;
    if (filter === 'walkable' && !isWalkable) return;
    if (filter === 'wall' && Math.abs(ny) > WALKABLE_NY) return;
    bestT = dist;
    best = {
      distance: dist,
      point: [ox + dx * dist, oy + dy * dist, oz + dz * dist],
      normal: [nx, ny, nz],
      meshName: name,
      meshIndex: mIdx,
      nodeIndex: typeof mesh.nodeIndex === 'number' ? mesh.nodeIndex : -1,
      walkable: isWalkable,
      mesh,
      ...(curInstanceId !== undefined ? {instanceId: curInstanceId} : {}),
    };
  };

  for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
    const mesh = meshes[mIdx];
    if (!mesh || mesh.isPluginMesh) continue;
    const name = String(mesh.name ?? '');
    if (name.startsWith('__')) continue;
    const meta = mesh.extras ?? mesh.userData ?? {};
    const xr = meta.xr ?? {};
    const collider = normalizeColliderMode(xr.collider ?? meta.collider);
    const isColliderOnly = collider === 'only';
    if (filter === 'pick') {
      if (mesh.visible === false || meta.noHit || xr.pointerEvents === 'none') continue;
      if (mesh.object3d && !isObject3dTreeVisible(mesh.object3d)) continue;
    } else {
      if (mesh.visible === false && !isColliderOnly) continue;
      if (filter !== 'all' && collider === false) {
        continue;
      }
    }
    const navHint = resolveMeshNavHint(mesh, viewer?.gltf);
    if (filter === 'walkable' && (navHint === false || navHint === 'blocked')) {
      continue;
    }
    const isMergedBatch = xr.batched === true || name.startsWith('Batch_');
    const effMaxTris =
      !explicitMaxTris && isMergedBatch
        ? Math.max(maxMeshTris, DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS)
        : maxMeshTris;

    const nodeWm = getMeshWorldMatrix(mesh, viewer);
    const prims = mesh.primitives;
    if (!Array.isArray(prims)) continue;

    const instMats = getMeshInstanceMatrices(mesh);
    const instCount = instMats ? instMats.count : 1;
    // Broad-phase AABB check before decoding quantized vertex attributes or
    // expanding thousands of instanced matrices on the first walk-mode ray.
    const obj3d = mesh.object3d;
    const preBox =
      instCount > 1
        ? readBox3IfFinite(obj3d?.boundingBox)
        : prims.length === 1
          ? readBox3IfFinite(obj3d?.geometry?.boundingBox)
          : null;
    if (preBox && !rayHitsWorldAabb(ox, oy, oz, dx, dy, dz, bestT, preBox, nodeWm)) {
      continue;
    }
    for (const prim of prims) {
      const pos = resolvePrimitivePositions(mesh, prim);
      if (!pos || pos.length < 9) continue;
      const pMeta = getAttrCacheMeta(mesh, prim, 'position', pos as object);
      const localBox = getLocalBox(pos as ArrayLike<number> & object, pMeta.ver, pMeta.key);
      if (
        instMats &&
        instCount > 1 &&
        !rayHitsWorldAabb(
          ox, oy, oz, dx, dy, dz, bestT,
          getInstancedUnionLocalBox(instMats.array, instCount, instMats.version, localBox),
          nodeWm,
        )
      ) {
        continue;
      }
      const idx = resolvePrimitiveIndices(mesh, prim);
      const iMeta = idx ? getAttrCacheMeta(mesh, prim, 'index', idx as object) : null;
      const triCount = idx ? (idx.length / 3) | 0 : (pos.length / 9) | 0;
      const mode: 0 | 1 | 2 =
        filter === 'pick'
          ? 0
          : collider === 'capsule'
            ? 2
            : collider === 'box' || (collider === undefined && triCount > effMaxTris)
              ? 1
              : 0;
      for (let inst = 0; inst < instCount; inst++) {
        const wm = instMats
          ? mulAffineMat4(nodeWm, instMats.array, inst * 16, instWmScratch)
          : nodeWm;
        const entryT = rayWorldAabbT(ox, oy, oz, dx, dy, dz, bestT, localBox, wm);
        if (!(entryT < Infinity && entryT <= bestT)) continue;
        let wmOff = -1;
        if (instMats) {
          if (instPoolUsed + 16 > _wtInstWmPool.length) {
            const grown = new Float32Array(_wtInstWmPool.length * 2);
            grown.set(_wtInstWmPool);
            _wtInstWmPool = grown;
          }
          wmOff = instPoolUsed;
          _wtInstWmPool.set(instWmScratch, wmOff);
          instPoolUsed += 16;
        }
        cands.push({
          t: entryT,
          mesh,
          mIdx,
          name,
          navHint,
          pos: pos as ArrayLike<number> & object,
          idx: (idx as (ArrayLike<number> & object) | null) ?? null,
          posKey: pMeta.key,
          idxKey: iMeta ? iMeta.key : null,
          pVer: pMeta.ver,
          iVer: iMeta?.ver,
          localBox,
          triCount,
          mode,
          instId: instMats ? inst : undefined,
          wm: instMats ? IDENTITY_MAT : wm,
          wmOff,
        });
      }
    }
  }

  // Visit AABB-intersecting primitives near-to-far so closer walls/floors prune
  // distant rooms before traversing their triangle BVHs.
  const nCands = cands.length;
  if (nCands > 1) {
    if (nCands <= 32) {
      for (let i = 1; i < nCands; i++) {
        const key = cands[i]!;
        let j = i - 1;
        while (j >= 0 && cands[j]!.t > key.t) {
          cands[j + 1] = cands[j]!;
          j--;
        }
        cands[j + 1] = key;
      }
    } else {
      cands.sort((a, b) => a.t - b.t);
    }
  }

  for (let ci = 0; ci < nCands; ci++) {
    const c = cands[ci]!;
    if (c.t > bestT) break;
    const wm = c.wmOff >= 0 ? _wtInstWmPool.subarray(c.wmOff, c.wmOff + 16) : c.wm;
    curInstanceId = c.instId;
    const {mesh, mIdx, name, navHint, pos, idx, triCount, mode, localBox} = c;

    if (mode !== 0) {
      const localRay = worldRayToLocal(wm, ox, oy, oz, dx, dy, dz);
      if (localRay) {
        const hit =
          mode === 2
            ? intersectLocalCapsule(localRay.lo, localRay.ld, localBox, bestT)
            : intersectLocalBox(localRay.lo, localRay.ld, localBox, bestT);
        if (hit) {
          const [nx, ny, nz] = localNormalToWorld(
            localRay.cof,
            hit.normal[0],
            hit.normal[1],
            hit.normal[2],
            dx,
            dy,
            dz,
          );
          considerHit(hit.t, nx, ny, nz, navHint, name, mIdx, mesh);
        }
      }
      continue;
    }

    // Use local-space flat-array 8-bin SAH BVH for primitives >= WT_BVH_MIN_TRIS.
    // `bestT` only shrinks inside `considerHit` after `filter` accepts a hit, so
    // e.g. a closer vertical wall never prunes a farther walkable floor.
    const pickSide = filter === 'pick' ? pickMaterialSide(mesh) : 2;
    if (triCount >= WT_BVH_MIN_TRIS) {
      const localRay = worldRayToLocal(wm, ox, oy, oz, dx, dy, dz);
      if (localRay) {
        const bvh = getWalkthroughPrimBvh(c.posKey, c.idxKey, pos, idx, triCount, c.pVer, c.iVer);
        if (bvh.n === 0) continue;
        const lox = localRay.lo[0], loy = localRay.lo[1], loz = localRay.lo[2];
        const ldx = localRay.ld[0], ldy = localRay.ld[1], ldz = localRay.ld[2];
        if (!Number.isFinite(lox + loy + loz + ldx + ldy + ldz)) continue;
        const cof = localRay.cof;
        const tris = bvh.t;
        const testLeaf = (start: number, end: number) => {
          for (let ti = start; ti < end; ti++) {
            const o = ti * 9;
            const e1x = tris[o + 3]!, e1y = tris[o + 4]!, e1z = tris[o + 5]!;
            const e2x = tris[o + 6]!, e2y = tris[o + 7]!, e2z = tris[o + 8]!;
            const px = ldy * e2z - ldz * e2y;
            const py = ldz * e2x - ldx * e2z;
            const pz = ldx * e2y - ldy * e2x;
            const det = e1x * px + e1y * py + e1z * pz;
            const absDet = det < 0 ? -det : det;
            if (!(absDet > 0)) continue;
            if (pickSide === 0 && det < 0) continue;
            if (pickSide === 1 && det > 0) continue;
            const sign = det < 0 ? -1 : 1;
            const bEps = 1e-7 * absDet;
            const sx = lox - tris[o]!, sy = loy - tris[o + 1]!, sz = loz - tris[o + 2]!;
            const u = sign * (sx * px + sy * py + sz * pz);
            if (!(u >= -bEps && u <= absDet + bEps)) continue;
            const qx = sy * e1z - sz * e1y;
            const qy = sz * e1x - sx * e1z;
            const qz = sx * e1y - sy * e1x;
            const v = sign * (ldx * qx + ldy * qy + ldz * qz);
            if (!(v >= -bEps && u + v <= absDet + bEps)) continue;
            const dist = (sign * (e2x * qx + e2y * qy + e2z * qz)) / absDet;
            if (!(dist > 1e-5 && dist < bestT)) continue;
            const lnx = e1y * e2z - e1z * e2y;
            const lny = e1z * e2x - e1x * e2z;
            const lnz = e1x * e2y - e1y * e2x;
            let nx = cof[0] * lnx + cof[1] * lny + cof[2] * lnz;
            let ny = cof[3] * lnx + cof[4] * lny + cof[5] * lnz;
            let nz = cof[6] * lnx + cof[7] * lny + cof[8] * lnz;
            const nl = Math.hypot(nx, ny, nz);
            if (!(nl > 0 && Number.isFinite(nl))) continue;
            const inl = 1 / nl;
            nx *= inl; ny *= inl; nz *= inl;
            if (nx * dx + ny * dy + nz * dz > 0) {
              nx = -nx; ny = -ny; nz = -nz;
            }
            considerHit(dist, nx, ny, nz, navHint, name, mIdx, mesh);
          }
        };
        const bb = bvh.b;
        const bm = bvh.m;
        if (bb.length === 0) {
          testLeaf(0, bvh.n);
          continue;
        }
        const ix = Math.abs(ldx) >= 1e-30 ? 1 / ldx : 0;
        const iy = Math.abs(ldy) >= 1e-30 ? 1 / ldy : 0;
        const iz = Math.abs(ldz) >= 1e-30 ? 1 / ldz : 0;
        const rootT = wtRayAabbT(bb, 0, lox, loy, loz, ix, iy, iz, bestT);
        if (!(rootT < Infinity && rootT <= bestT)) continue;
        let sp = 0;
        WT_NSTK[sp] = 0;
        WT_TSTK[sp++] = rootT;
        while (sp > 0) {
          const nt = WT_TSTK[--sp]!;
          const ni = WT_NSTK[sp]!;
          if (!(nt < Infinity && nt <= bestT)) continue;
          const f = bm[ni * 2]!, cnt = bm[ni * 2 + 1]!;
          if (cnt > 0) {
            testLeaf(f, f + cnt);
            continue;
          }
          const r = f + 1;
          const tl = wtRayAabbT(bb, f * 6, lox, loy, loz, ix, iy, iz, bestT);
          const tr = wtRayAabbT(bb, r * 6, lox, loy, loz, ix, iy, iz, bestT);
          const hitL = tl < Infinity && tl <= bestT;
          const hitR = tr < Infinity && tr <= bestT;
          if (hitL && hitR) {
            if (tl < tr) {
              WT_NSTK[sp] = r; WT_TSTK[sp++] = tr;
              WT_NSTK[sp] = f; WT_TSTK[sp++] = tl;
            } else {
              WT_NSTK[sp] = f; WT_TSTK[sp++] = tl;
              WT_NSTK[sp] = r; WT_TSTK[sp++] = tr;
            }
          } else if (hitL) {
            WT_NSTK[sp] = f; WT_TSTK[sp++] = tl;
          } else if (hitR) {
            WT_NSTK[sp] = r; WT_TSTK[sp++] = tr;
          }
        }
        continue;
      }
    }

    for (let t = 0; t < triCount; t++) {
      const i0 = (idx ? idx[t * 3]! : t * 3) * 3;
      const i1 = (idx ? idx[t * 3 + 1]! : t * 3 + 1) * 3;
      const i2 = (idx ? idx[t * 3 + 2]! : t * 3 + 2) * 3;
      if (i0 < 0 || i1 < 0 || i2 < 0 || i0 + 2 >= pos.length || i1 + 2 >= pos.length || i2 + 2 >= pos.length) continue;
      const a0 = pos[i0]!, a1 = pos[i0 + 1]!, a2 = pos[i0 + 2]!;
      const b0 = pos[i1]!, b1 = pos[i1 + 1]!, b2 = pos[i1 + 2]!;
      const c0 = pos[i2]!, c1 = pos[i2 + 1]!, c2 = pos[i2 + 2]!;

      const ax = wm[0]! * a0 + wm[4]! * a1 + wm[8]! * a2 + wm[12]!;
      const ay = wm[1]! * a0 + wm[5]! * a1 + wm[9]! * a2 + wm[13]!;
      const az = wm[2]! * a0 + wm[6]! * a1 + wm[10]! * a2 + wm[14]!;
      const bx = wm[0]! * b0 + wm[4]! * b1 + wm[8]! * b2 + wm[12]!;
      const by = wm[1]! * b0 + wm[5]! * b1 + wm[9]! * b2 + wm[13]!;
      const bz = wm[2]! * b0 + wm[6]! * b1 + wm[10]! * b2 + wm[14]!;
      const cx = wm[0]! * c0 + wm[4]! * c1 + wm[8]! * c2 + wm[12]!;
      const cy = wm[1]! * c0 + wm[5]! * c1 + wm[9]! * c2 + wm[13]!;
      const cz = wm[2]! * c0 + wm[6]! * c1 + wm[10]! * c2 + wm[14]!;

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      const absDet = det < 0 ? -det : det;
      if (!(absDet > 1e-12)) continue;
      if (pickSide === 0 && det < 0) continue;
      if (pickSide === 1 && det > 0) continue;
      const sign = det < 0 ? -1 : 1;
      const bEps = 1e-7 * absDet;
      const sx = ox - ax, sy = oy - ay, sz = oz - az;
      const u = sign * (sx * px + sy * py + sz * pz);
      if (!(u >= -bEps && u <= absDet + bEps)) continue;
      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = sign * (dx * qx + dy * qy + dz * qz);
      if (!(v >= -bEps && u + v <= absDet + bEps)) continue;
      const dist = (sign * (e2x * qx + e2y * qy + e2z * qz)) / absDet;
      if (!(dist > 1e-5 && dist < bestT)) continue;

      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz);
      if (!(nl > 0 && Number.isFinite(nl))) continue;
      nx /= nl; ny /= nl; nz /= nl;
      if (nx * dx + ny * dy + nz * dz > 0) {
        nx = -nx; ny = -ny; nz = -nz;
      }
      considerHit(dist, nx, ny, nz, navHint, name, mIdx, mesh);
    }
  }

  return best;
}

interface InteractivityIndex {
  parentMap: Int32Array;
  onSelectNodes: Set<number>;
  onSelectMeshNames: Set<string>;
}

const interactivityCache = new WeakMap<object, InteractivityIndex>();

function getInteractivityIndex(gltf: any): InteractivityIndex {
  if (!gltf || typeof gltf !== 'object') {
    return {
      parentMap: new Int32Array(0),
      onSelectNodes: new Set(),
      onSelectMeshNames: new Set(),
    };
  }
  let cached = interactivityCache.get(gltf);
  if (cached) return cached;
  const nodes: any[] = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const parentMap = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    const ch = nodes[i]?.children;
    if (!Array.isArray(ch)) continue;
    for (const c of ch) {
      if (typeof c === 'number' && c >= 0 && c < nodes.length) {
        parentMap[c] = i;
      }
    }
  }
  const onSelectNodes = new Set<number>();
  const onSelectMeshNames = new Set<string>();
  const ext = gltf.extensions?.KHR_interactivity;
  const graph = Array.isArray(ext?.graphs) ? ext.graphs[ext.graph ?? 0] : ext;
  const decls: any[] = Array.isArray(graph?.declarations)
    ? graph.declarations
    : [];
  for (const gNode of graph?.nodes ?? []) {
    const op =
      gNode?.op ??
      (typeof gNode?.declaration === 'number'
        ? decls[gNode.declaration]?.op
        : '');
    if (!/^(pointer|event|scene)\/onSelect$/.test(String(op))) continue;
    const cfg = gNode.configuration ?? {};
    const readCfg = (k: string) => {
      const v = cfg[k];
      return v && typeof v === 'object' && 'value' in v ? v.value : v;
    };
    const tMesh = readCfg('meshName');
    if (typeof tMesh === 'string' && tMesh) onSelectMeshNames.add(tMesh);
    const tNode = readCfg('nodeIndex') ?? readCfg('node');
    const nNum = Number(tNode);
    if (tNode !== undefined && tNode !== null && Number.isFinite(nNum) && nNum >= 0) {
      onSelectNodes.add(Math.trunc(nNum));
    }
  }
  cached = {parentMap, onSelectNodes, onSelectMeshNames};
  interactivityCache.set(gltf, cached);
  return cached;
}

function classifyInteractKind(
  name: string,
  meta: any,
): WalkthroughInteractKind {
  const hint = String(meta?.xr?.interact ?? meta?.interact ?? '')
    .trim()
    .toLowerCase();
  if (hint === 'door' || meta?.door) return 'door';
  if (hint === 'window' || meta?.window) return 'window';
  if (hint === 'drawer' || meta?.drawer) return 'drawer';
  if (hint === 'elevator' || meta?.elevator) return 'elevator';
  const low = name.toLowerCase();
  if (low.includes('door')) return 'door';
  if (low.includes('window') || low.includes('sash')) return 'window';
  if (low.includes('drawer')) return 'drawer';
  if (low.includes('elevator') || low.includes('lift')) return 'elevator';
  return 'interactive';
}

/**
 * Checks whether a raycast `hit` belongs to a `KHR_interactivity` `onSelect`
 * target (door, window, drawer, elevator, or generic interactive node).
 */
export function findInteractiveTarget(
  hit: WalkthroughRayHit | null,
  gltf: any,
): WalkthroughInteractTarget | null {
  if (!hit) return null;
  const idx = getInteractivityIndex(gltf);
  const mesh = hit.mesh;
  const mMeta = mesh?.extras ?? mesh?.userData ?? {};
  if (
    idx.onSelectMeshNames.has(hit.meshName) ||
    mMeta.interactivity?.onSelect ||
    mMeta.xr?.interact
  ) {
    const kind = classifyInteractKind(hit.meshName, mMeta);
    return {
      kind,
      label: hit.meshName || kind,
      targetNodeIndex: hit.nodeIndex,
      hit,
    };
  }
  const nodes: any[] = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  let cur = hit.nodeIndex;
  let guard = 0;
  let matchedNode = -1;
  let matchedMeta: any = null;
  let matchedName = hit.meshName;
  while (cur >= 0 && cur < nodes.length && guard++ < 64) {
    const nd = nodes[cur];
    const nMeta = nd?.extras ?? {};
    if (
      idx.onSelectNodes.has(cur) ||
      nMeta.interactivity?.onSelect ||
      nMeta.xr?.interact
    ) {
      matchedNode = cur;
      matchedMeta = nMeta;
      if (nd?.name) matchedName = nd.name;
      break;
    }
    cur = idx.parentMap[cur];
  }
  if (matchedNode < 0) return null;
  // Walk up one more level to pick up parent rig classification (e.g. `Door1` -> `door`).
  let kind = classifyInteractKind(matchedName, matchedMeta);
  if (kind === 'interactive') {
    let anc = idx.parentMap[matchedNode];
    let g2 = 0;
    while (anc >= 0 && anc < nodes.length && g2++ < 8) {
      const aNode = nodes[anc];
      const ak = classifyInteractKind(aNode?.name ?? '', aNode?.extras ?? {});
      if (ak !== 'interactive') {
        kind = ak;
        break;
      }
      anc = idx.parentMap[anc];
    }
  }
  return {
    kind,
    label: matchedName || kind,
    targetNodeIndex: matchedNode,
    hit,
  };
}

/**
 * Per-element walkthrough state machine & input controller.
 */
const customBookmarkInputs = new WeakMap<WalkthroughController, WalkthroughBookmarkInput[]>();

export class WalkthroughController {
  private mode: WalkthroughNavigationMode = 'orbit';
  private collision: WalkthroughCollisionMode = 'auto';
  private standEyeHeight = 1.65;
  private crouchEyeHeight = 1.05;
  private currentEyeHeight = 1.65;
  private walkSpeed = DEFAULT_WALK_SPEED;
  private walkFov: number | null = DEFAULT_WALK_FOV;
  /** Height of the last walkable surface stood on (void-hover fallback). */
  private lastGroundY: number | null = null;
  /** Orbit camera captured on entering walk/fly, restored on exit. */
  private savedOrbit: {
    target: [number, number, number] | null;
    thetaDeg: number;
    phiDeg: number;
    distance: number;
  } | null = null;
  private maxGlideDistance: number | null = null;
  private savedFov: number | null = null;
  /** Orbit `auto-rotate` state, paused in walk/fly and restored on exit. */
  private savedAutoRotate: boolean | null = null;
  private jumpSpeed = 4.6;
  private gravity = 9.81;
  private interactDistance = 2.8;
  private autoOpenRadius = 0;
  private showBookmarksUi = false;

  private footPos: [number, number, number] = [0, 0, 2];
  private velX = 0;
  private velY = 0;
  private velZ = 0;
  private vy = 0;
  private grounded = true;
  private crouchToggle = false;
  private autoCrouch = true;
  private autoCrouched = false;
  private autoDuckHold = 0;
  private crouching = false;
  private flying = false;
  private yawDeg = 0;
  private pitchDeg = 0;
  private initializedPose = false;
  private savedInteractive: boolean | null = null;
  private distanceCalibrated = false;
  private actualDistance = 1.0;

  // Named camera bookmarks
  private bookmarks: WalkthroughBookmark[] = [];
  private customBookmarks = false;
  private activeBookmarkIndex = -1;
  private bookmarksEl: HTMLElement | null = null;
  private bookmarksMount: HTMLElement | null = null;
  private bookmarksInsetRaf: number | null = null;
  private bookmarkTransition: {
    fromPos: [number, number, number];
    toPos: [number, number, number];
    fromYaw: number;
    deltaYaw: number;
    fromPitch: number;
    toPitch: number;
    elapsed: number;
    duration: number;
  } | null = null;

  // Moving platform tracking (for elevators & lifts)
  private standingMesh: any = null;
  private standingLocalFoot: [number, number, number] | null = null;

  // Proximity auto-open door state (key -> original target for faithful close dispatch)
  private autoOpenAccum = 0;
  private readonly autoOpenedDoors = new Map<string, WalkthroughInteractTarget>();
  /**
   * Doors the user clicked / pressed [E] on. Auto-open leaves them alone until
   * the walker leaves their zone, so a manual toggle is never undone by the
   * proximity logic on the next tick.
   */
  private readonly manualDoors = new Set<string>();
  /**
   * Closed-state center of each door, used for auto-open distances so a door
   * swinging open (its slab center moving ~0.5 m) doesn't read as "walker
   * moved away" and auto-close itself.
   */
  private readonly doorAnchors = new Map<string, [number, number, number]>();
  /**
   * Believed open state per door. `pointer/onSelect` door graphs toggle, so
   * auto-open must only fire on closed doors and auto-close on open ones.
   */
  private readonly doorOpen = new Map<string, boolean>();

  // Optional HUD reticle / interact prompt & click-to-glide floor ring
  private hudEl: HTMLElement | null = null;
  private lastHudText = '';
  private ringEl: HTMLElement | null = null;
  private hoverRingEl: HTMLElement | null = null;
  private hoverPoint: [number, number, number] | null = null;
  private hoverClient: [number, number] | null = null;
  private hoverRaf: number | null = null;
  private glideRing: {
    point: [number, number, number];
    elapsed: number;
    duration: number;
  } | null = null;

  private readonly keys = new Set<string>();
  private arrowKeys: WalkthroughArrowKeysMode = 'turn';
  private turnSpeedDeg = DEFAULT_TURN_SPEED_DEG;
  private customKeyBindings: Partial<Record<WalkthroughAction, string[]>> = {};
  private resolvedBindings: WalkthroughKeyBindings = {...BASE_KEY_BINDINGS};
  private readonly boundCodes = new Set<string>();
  private altEventHeld = false;
  private dragging = false;
  private dragPointerId = -1;
  private dragStartX = 0;
  private dragStartY = 0;
  private lastX = 0;
  private lastY = 0;
  private dragMoved = false;
  private readonly activeTouches = new Map<number, {x: number; y: number}>();
  private lastPinchY = 0;

  private glide: {
    from: [number, number, number];
    to: [number, number, number];
    elapsed: number;
    duration: number;
  } | null = null;

  private observer: MutationObserver | null = null;
  private readonly lastAttrs = new Map<string, string | null>();
  private pointerTarget: EventTarget | null = null;
  private listenersAttached = false;
  private disposed = false;
  private needsSettleStep = false;
  private verticalSettling = false;
  private lastTargetEyeHeight = 1.65;
  private probeMeshes: unknown = null;
  private hrKey = '';
  private hrVal = Infinity;
  private hudKey = '';

  private wakeViewer(viewer?: any, settle = false): void {
    if (settle) {
      this.needsSettleStep = true;
      this.hrKey = this.hudKey = '';
    }
    (viewer ?? this.host.viewer)?.requestRender?.();
  }

  private probeKey(viewer: any, extra: string): string {
    const m = viewer?.meshes;
    if (m !== this.probeMeshes) {
      this.probeMeshes = m;
      this.hrKey = this.hudKey = '';
    }
    return `${m?.length}|${viewer?.getShadowInvalidationCount?.()}|${this.footPos}|${extra}`;
  }

  private syncTargetEye(): void {
    this.lastTargetEyeHeight = this.crouching ? this.crouchEyeHeight : this.standEyeHeight;
    this.hrKey = this.hudKey = '';
  }

  private stopMotion(): void {
    this.glide = this.bookmarkTransition = this.glideRing = this.standingMesh = this.standingLocalFoot = null;
    this.removeGlideRing();
    this.velX = this.velY = this.velZ = this.vy = 0;
  }

  private wtMoving(): boolean {
    return (
      Boolean(this.glide || this.bookmarkTransition) ||
      Math.hypot(this.velX, this.velY, this.velZ) > 1e-4
    );
  }

  /** Returns `true` while walk/fly has active input/motion/settling (or passive platform tracking). */
  public needsContinuousFrame(viewer?: any, includePassive = true): boolean {
    const v = viewer ?? this.host.viewer;
    if (this.disposed || this.mode === 'orbit' || v?.xrSessionActive) return false;
    if (
      !this.initializedPose ||
      this.needsSettleStep ||
      this.verticalSettling ||
      this.dragging ||
      this.activeTouches.size > 0 ||
      this.glideRing ||
      this.wtMoving() ||
      Math.abs(this.vy) > 1e-4
    ) {
      return true;
    }
    for (const c of this.keys) {
      if ((c !== 'AltLeft' && c !== 'AltRight') || this.continuousCode(c)) return true;
    }
    return (
      !this.flying &&
      ((this.collision !== 'none' && !this.grounded && this.gravity > 0) ||
        this.autoDuckHold > 0 ||
        Math.abs(this.currentEyeHeight - this.lastTargetEyeHeight) > 1e-4 ||
        Boolean(includePassive && this.standingMesh && this.standingLocalFoot && isViewerAnimating(v)))
    );
  }

  constructor(private readonly host: WalkthroughHostElement) {
    this.rebuildBindings();
    this.syncFromAttributes(false);
    if (typeof MutationObserver !== 'undefined' && host instanceof Node) {
      this.observer = new MutationObserver((records) => {
        const changed = new Set<string>();
        if (Array.isArray(records)) {
          for (const rec of records) {
            if (rec.attributeName) changed.add(rec.attributeName.toLowerCase());
          }
        }
        this.syncFromAttributes(true, changed.size > 0 ? changed : undefined);
      });
      this.observer.observe(host, {
        attributes: true,
        attributeFilter: OBSERVED_ATTRS,
      });
    }
  }

  public getMode(): WalkthroughNavigationMode {
    return this.mode;
  }

  public getWalkFov(): number | null {
    return this.walkFov;
  }

  /**
   * Updates the vertical walk/fly field of view (`null` inherits/restores the
   * orbit FOV) live without leaving Walk/Fly mode or resetting the pose.
   */
  public setWalkFov(fov: number | null): void {
    if (fov === null) {
      this.walkFov = null;
    } else if (typeof fov === 'number' && Number.isFinite(fov) && fov > 0) {
      this.walkFov = Math.max(12, Math.min(MAX_WALK_FOV, fov));
    } else {
      this.walkFov = DEFAULT_WALK_FOV;
    }
    this.applyWalkFovToViewer(this.host.viewer);
  }

  public getCollisionMode(): WalkthroughCollisionMode {
    return this.collision;
  }

  public getArrowKeys(): WalkthroughArrowKeysMode {
    return this.arrowKeys;
  }

  public setArrowKeys(mode: WalkthroughArrowKeysMode): void {
    const next = parseArrowKeysMode(mode);
    if (next === this.arrowKeys) return;
    this.arrowKeys = next;
    this.rebuildBindings();
  }

  public getTurnSpeed(): number {
    return this.turnSpeedDeg;
  }

  public setTurnSpeed(degPerSec: number): void {
    this.turnSpeedDeg =
      typeof degPerSec === 'number' && Number.isFinite(degPerSec)
        ? Math.max(MIN_TURN_SPEED_DEG, Math.min(MAX_TURN_SPEED_DEG, degPerSec))
        : DEFAULT_TURN_SPEED_DEG;
  }

  public getKeyBindings(): WalkthroughKeyBindings {
    const copy = {} as WalkthroughKeyBindings;
    for (const a of WALKTHROUGH_ACTIONS) copy[a] = [...this.resolvedBindings[a]];
    return copy;
  }

  public setKeyBindings(bindings: WalkthroughKeyBindingsInput | null): void {
    const next: Partial<Record<WalkthroughAction, string[]>> = {};
    if (bindings && typeof bindings === 'object') {
      for (const a of WALKTHROUGH_ACTIONS) {
        const raw = bindings[a];
        if (Array.isArray(raw)) {
          next[a] = [
            ...new Set(
              raw
                .filter((x): x is string => typeof x === 'string')
                .map((x) => x.trim())
                .filter(Boolean),
            ),
          ];
        }
      }
    }
    this.customKeyBindings = next;
    this.rebuildBindings();
  }

  /** Levels vertical pitch back to `0°` (cancels active bookmark transitions, preserves click-to-glide). */
  public levelPitch(): void {
    this.bookmarkTransition = null;
    if (this.pitchDeg !== 0) {
      this.pitchDeg = 0;
      if (this.mode !== 'orbit') this.applyPoseToViewer(this.host.viewer);
    }
  }

  private rebuildBindings(): void {
    const base = presetKeyBindings(this.arrowKeys);
    this.boundCodes.clear();
    for (const a of WALKTHROUGH_ACTIONS) {
      const codes = [...(this.customKeyBindings[a] ?? base[a])];
      this.resolvedBindings[a] = codes;
      for (const code of codes) this.boundCodes.add(code);
    }
  }

  private altHeld(): boolean {
    return (
      this.keys.has('AltLeft') ||
      this.keys.has('AltRight') ||
      this.altEventHeld
    );
  }

  private codeBound(code: string, action: WalkthroughAction): boolean {
    return this.resolvedBindings[action].includes(code);
  }

  private codeActiveInMode(code: string): boolean {
    const canFlyAxes = this.flying || this.collision === 'none';
    const walkColliding = !this.flying && this.collision !== 'none';
    for (const a of WALKTHROUGH_ACTIONS) {
      if (!this.resolvedBindings[a].includes(code)) continue;
      if ((a === 'flyUp' || a === 'flyDown') && !canFlyAxes) continue;
      if (
        (a === 'jump' || a === 'interact' || a === 'crouchHold') &&
        !walkColliding
      ) {
        continue;
      }
      if (a === 'crouch' && this.flying) continue;
      return true;
    }
    return false;
  }

  private actionActive(
    action: WalkthroughAction,
    altTurnMod: boolean,
  ): boolean {
    const canRemapTo = (to: WalkthroughAction) =>
      this.customKeyBindings[to]?.length !== 0;
    for (const c of this.resolvedBindings[action]) {
      if (!this.keys.has(c)) continue;
      if (
        altTurnMod &&
        ALT_TURN_REMAP.some(
          ([from, to, key]) =>
            from === action && key === c && canRemapTo(to),
        )
      ) {
        continue;
      }
      return true;
    }
    return (
      altTurnMod &&
      ALT_TURN_REMAP.some(
        ([from, to, key]) =>
          to === action &&
          canRemapTo(to) &&
          this.keys.has(key) &&
          this.resolvedBindings[from].includes(key),
      )
    );
  }

  private continuousCode(code: string): boolean {
    for (let i = 0; i < 12; i++) {
      if (this.codeBound(code, WALKTHROUGH_ACTIONS[i])) return true;
    }
    return false;
  }

  private cancelsBookmarkCode(code: string): boolean {
    const end = this.flying || this.collision === 'none' ? 10 : 8;
    for (let i = 0; i < end; i++) {
      if (this.codeBound(code, WALKTHROUGH_ACTIONS[i])) return true;
    }
    return false;
  }

  public getPose(): WalkthroughPose {
    return {
      position: [this.footPos[0], this.footPos[1], this.footPos[2]],
      yawDeg: this.yawDeg,
      pitchDeg: this.pitchDeg,
      eyeHeight: this.currentEyeHeight,
      grounded: this.grounded,
      crouching: this.crouching,
      flying: this.flying,
      vy: this.vy,
    };
  }

  public setNavigationMode(mode: WalkthroughNavigationMode): void {
    const next: WalkthroughNavigationMode =
      mode === 'fly' ? 'fly' : mode === 'walkthrough' ? 'walkthrough' : 'orbit';
    const wasActive = this.mode !== 'orbit';
    const wantFly = next === 'fly';
    if (next === this.mode && this.flying === wantFly) {
      if (next !== 'orbit') this.activateWalkthrough();
      return;
    }
    this.mode = next;
    this.flying = wantFly;
    if (wantFly) {
      this.vy = 0;
      this.grounded = false;
      this.crouching = false;
      this.crouchToggle = false;
      this.autoCrouched = false;
      this.autoDuckHold = 0;
      this.standingMesh = null;
      this.standingLocalFoot = null;
    }
    if (next !== 'orbit') {
      this.syncTargetEye();
      if (!wasActive) this.activateWalkthrough();
      else this.applyPoseToViewer(this.host.viewer);
      this.wakeViewer(undefined, true);
    } else {
      this.deactivateWalkthrough();
    }
    if (typeof CustomEvent !== 'undefined') {
      this.host.dispatchEvent?.(
        new CustomEvent('navigation-change', {
          bubbles: true,
          composed: true,
          detail: {mode: this.mode, flying: this.flying},
        }),
      );
    }
  }

  public setFlightMode(enabled: boolean): void {
    const want = Boolean(enabled);
    if (this.mode === 'orbit') {
      if (want) this.setNavigationMode('fly');
      return;
    }
    if (this.flying === want) return;
    this.flying = want;
    this.mode = want ? 'fly' : 'walkthrough';
    if (want) {
      this.vy = 0;
      this.grounded = false;
      this.crouching = false;
      this.crouchToggle = false;
      this.autoCrouched = false;
      this.autoDuckHold = 0;
      this.standingMesh = null;
      this.standingLocalFoot = null;
      this.glide = null;
      this.clearHoverRing();
    }
    this.syncTargetEye();
    this.wakeViewer(undefined, true);
    if (typeof CustomEvent !== 'undefined') {
      this.host.dispatchEvent?.(
        new CustomEvent('flight-change', {
          bubbles: true,
          composed: true,
          detail: {flying: this.flying},
        }),
      );
    }
  }

  public setCrouching(enabled: boolean): void {
    if (this.flying) return;
    this.crouchToggle = Boolean(enabled);
    if (this.crouchToggle) {
      this.crouching = true;
    } else if (this.canStandUp(this.host.viewer)) {
      this.autoCrouched = false;
      this.crouching = false;
    } else if (this.autoCrouch) {
      this.autoCrouched = true;
      this.crouching = true;
    }
    this.syncTargetEye();
    this.wakeViewer();
  }

  /** Launches an upward jump when grounded & not flying. Returns true if jumped. */
  public jump(): boolean {
    if (
      this.mode === 'orbit' ||
      this.flying ||
      this.collision === 'none' ||
      !this.grounded ||
      this.jumpSpeed <= 0
    ) {
      return false;
    }
    const v = this.host.viewer;
    if (v?.meshes?.length) {
      const ceil = raycastWalkthroughScene(
        v.meshes,
        [this.footPos[0], this.footPos[1] + this.currentEyeHeight * 0.5, this.footPos[2]],
        [0, 1, 0],
        this.currentEyeHeight * 0.5 + HEAD_CLEARANCE + 0.08,
        'all',
        v,
      );
      if (ceil) return false;
    }
    this.glide = null;
    this.vy = this.jumpSpeed;
    this.grounded = false;
    this.standingMesh = null;
    this.standingLocalFoot = null;
    this.wakeViewer(v);
    return true;
  }

  /**
   * Interacts with the interactive door/drawer/window/elevator currently aimed
   * at along the center eye ray (within `interactDistance`).
   */
  public interact(viewerOverride?: any): WalkthroughInteractTarget | null {
    const v = viewerOverride ?? this.host.viewer;
    if (!v || !Array.isArray(v.meshes)) return null;
    const eye = this.getEyePoint();
    const dir = this.getLookDirection();
    const hit = raycastWalkthroughScene(
      v.meshes,
      eye,
      dir,
      this.interactDistance,
      'all',
      v,
    );
    const target = findInteractiveTarget(hit, v.gltf);
    if (!target) return null;
    this.dispatchInteract(v, target);
    return target;
  }

  public getBookmarks(): WalkthroughBookmark[] {
    return this.bookmarks.map((b) => ({
      ...b,
      position: [b.position[0], b.position[1], b.position[2]],
      ...(b.eyePosition
        ? {eyePosition: [b.eyePosition[0], b.eyePosition[1], b.eyePosition[2]] as [number, number, number]}
        : {}),
      ...(b.target
        ? {target: [b.target[0], b.target[1], b.target[2]] as [number, number, number]}
        : {}),
    }));
  }

  public setBookmarks(bookmarks: readonly WalkthroughBookmarkInput[]): void {
    this.customBookmarks = true;
    const saved = (bookmarks ?? []).map((b) =>
      b && typeof b === 'object'
        ? {
            ...b,
            ...(Array.isArray(b.position)
              ? {position: [b.position[0], b.position[1], b.position[2]] as [number, number, number]}
              : {}),
            ...(Array.isArray(b.eyePosition)
              ? {eyePosition: [b.eyePosition[0], b.eyePosition[1], b.eyePosition[2]] as [number, number, number]}
              : {}),
            ...(Array.isArray(b.target)
              ? {target: [b.target[0], b.target[1], b.target[2]] as [number, number, number]}
              : {}),
          }
        : b,
    );
    customBookmarkInputs.set(this, saved);
    this.bookmarks = [];
    for (const b of saved) {
      const nb = normalizeBookmark(b, undefined, undefined, this.standEyeHeight);
      if (nb) this.bookmarks.push(nb);
    }
    this.activeBookmarkIndex = -1;
    this.renderBookmarksUi();
  }

  /**
   * Navigates to a named or 0-based indexed camera bookmark. Cuts immediately
   * by default (when `duration` is omitted, non-finite, or `<= 0`); pass a
   * positive `duration` in seconds (clamped to `[0.05, 4]`) to glide.
   */
  public goToBookmark(
    nameOrIndex: string | number,
    options?: {duration?: number},
  ): boolean {
    let idx = -1;
    if (typeof nameOrIndex === 'number') {
      if (Number.isInteger(nameOrIndex) && nameOrIndex >= 0 && nameOrIndex < this.bookmarks.length) {
        idx = nameOrIndex;
      }
    } else if (typeof nameOrIndex === 'string') {
      const q = nameOrIndex.trim().toLowerCase();
      idx = this.bookmarks.findIndex((b) => b.name.toLowerCase() === q);
    }
    if (idx < 0) return false;
    const bm = this.bookmarks[idx];
    this.activeBookmarkIndex = idx;
    const fromOrbit = this.mode === 'orbit';
    const targetYaw = bm.yawDeg ?? this.yawDeg;
    const targetPitch = bm.pitchDeg ?? this.pitchDeg;
    const rawDur = options?.duration;
    const dur =
      typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0
        ? Math.max(BOOKMARK_MIN_DURATION, Math.min(BOOKMARK_MAX_DURATION, rawDur))
        : 0;
    const jump =
      dur <= 0 ||
      fromOrbit ||
      !this.initializedPose ||
      (this.footPos.every((v, i) => v === bm.position[i]) &&
        this.yawDeg === targetYaw &&
        this.pitchDeg === targetPitch);
    if (jump) {
      this.bookmarkTransition = null;
      this.footPos = [...bm.position];
      this.yawDeg = targetYaw;
      this.pitchDeg = targetPitch;
      this.initializedPose = true;
      this.grounded = !this.flying;
    }
    if (fromOrbit) this.setNavigationMode('walkthrough');
    if (bm.fovDeg !== undefined && Number.isFinite(bm.fovDeg)) {
      this.walkFov = Math.max(12, Math.min(110, bm.fovDeg));
      this.applyWalkFovToViewer(this.host.viewer);
    }
    this.host.viewer?.setCameraLensShift?.(bm.lensShift ?? 0);
    this.stopMotion();
    if (jump) {
      this.refreshStandingPlatform(this.host.viewer);
      this.applyPoseToViewer(this.host.viewer);
    } else {
      this.bookmarkTransition = {
        fromPos: [...this.footPos],
        toPos: [...bm.position],
        fromYaw: this.yawDeg,
        deltaYaw: shortestAngleDeltaDeg(this.yawDeg, targetYaw),
        fromPitch: this.pitchDeg,
        toPitch: targetPitch,
        elapsed: 0,
        duration: dur,
      };
    }
    this.wakeViewer(undefined, true);
    this.renderBookmarksUi();
    if (typeof CustomEvent !== 'undefined') {
      this.host.dispatchEvent?.(
        new CustomEvent('bookmark-change', {
          bubbles: true,
          composed: true,
          detail: {
            index: idx,
            bookmark: {
              ...bm,
              position: [...bm.position],
              ...(bm.eyePosition ? {eyePosition: [...bm.eyePosition]} : {}),
              ...(bm.target ? {target: [...bm.target]} : {}),
            },
          },
        }),
      );
    }
    return true;
  }

  public teleportTo(
    x: number,
    y: number,
    z: number,
    yawDeg?: number,
    pitchDeg?: number,
  ): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return;
    }
    this.stopMotion();
    this.footPos = [x, y, z];
    if (yawDeg !== undefined && Number.isFinite(yawDeg)) this.yawDeg = yawDeg;
    if (pitchDeg !== undefined && Number.isFinite(pitchDeg)) {
      this.pitchDeg = Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, pitchDeg));
    }
    this.initializedPose = true;
    this.hrKey = this.hudKey = '';
    if (this.mode !== 'orbit') {
      this.applyPoseToViewer(this.host.viewer);
      this.wakeViewer(undefined, true);
    }
  }

  /**
   * Door bookkeeping for a viewer rebuild (context restore / pool rehydrate):
   * the interactivity VM restores doors as they were, so the believed
   * open/closed state and closed-state anchors must survive too. Auto-opened
   * doors come back as manual (their saved hit targets reference old meshes),
   * so proximity logic never toggles them the wrong way.
   */
  public exportDoorState(): {
    open: Array<[string, boolean]>;
    manual: string[];
    anchors: Array<[string, [number, number, number]]>;
  } {
    return {
      open: [...this.doorOpen],
      manual: [...new Set([...this.manualDoors, ...this.autoOpenedDoors.keys()])],
      anchors: [...this.doorAnchors].map(([k, v]) => [k, [v[0], v[1], v[2]]] as [string, [number, number, number]]),
    };
  }

  public importDoorState(st: ReturnType<WalkthroughController['exportDoorState']> | null | undefined): void {
    if (!st || this.disposed) return;
    this.doorOpen.clear();
    for (const [k, v] of st.open ?? []) if (typeof k === 'string') this.doorOpen.set(k, Boolean(v));
    this.manualDoors.clear();
    for (const k of st.manual ?? []) if (typeof k === 'string') this.manualDoors.add(k);
    this.autoOpenedDoors.clear();
    this.doorAnchors.clear();
    for (const [k, v] of st.anchors ?? []) {
      if (typeof k === 'string' && Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)) {
        this.doorAnchors.set(k, [v[0], v[1], v[2]]);
      }
    }
  }

  /** Called when a scene finishes loading on `viewer`. */
  public onModelLoaded(viewer: any): void {
    if (this.disposed) return;
    if (viewer && typeof viewer === 'object') {
      explicitWalkableCache.delete(viewer);
    }
    this.distanceCalibrated = false;
    this.standingMesh = null;
    this.standingLocalFoot = null;
    this.autoOpenedDoors.clear();
    this.manualDoors.clear();
    this.doorAnchors.clear();
    this.doorOpen.clear();
    this.hrKey = this.hudKey = '';
    if (!this.customBookmarks) {
      customBookmarkInputs.delete(this);
      this.bookmarks = extractWalkthroughBookmarks(
        viewer?.gltf,
        viewer?.worldMatrices,
        this.standEyeHeight,
      );
      this.activeBookmarkIndex = -1;
    }
    if (this.mode !== 'orbit') {
      this.needsSettleStep = true;
      this.activateWalkthrough(viewer);
    }
    this.renderBookmarksUi();
  }

  /** Per-frame update hook invoked from `ThreeLivePlugin.onUpdate`. */
  public step(viewer: any, dtSeconds: number): void {
    if (this.disposed || this.mode === 'orbit' || !viewer) return;
    // Yield cleanly to <xr-live> spatial-locomotion during immersive WebXR sessions.
    if (viewer.xrSessionActive) return;
    const dt = Math.max(0, Math.min(0.1, Number(dtSeconds) || 0));
    const wasSettling = this.needsSettleStep;
    const wasMoving = this.wtMoving();
    if (dt > 0) this.needsSettleStep = this.verticalSettling = false;
    let dirty = false;

    if (!this.initializedPose) {
      this.initStartPose(viewer, false);
      dirty = true;
    }

    // 1. Moving-platform carry (e.g. riding an elevator cab vertically/horizontally)
    if (
      !this.flying &&
      this.collision !== 'none' &&
      !this.glide &&
      this.grounded &&
      this.standingMesh &&
      this.standingMesh.visible !== false &&
      this.standingLocalFoot
    ) {
      const wm = getMeshWorldMatrix(this.standingMesh, viewer);
      const carried = transformPointMat4(wm, this.standingLocalFoot);
      const cdx = carried[0] - this.footPos[0];
      const cdy = carried[1] - this.footPos[1];
      const cdz = carried[2] - this.footPos[2];
      if (Math.abs(cdx) + Math.abs(cdy) + Math.abs(cdz) > 1e-6) {
        this.footPos[0] = carried[0];
        this.footPos[1] = carried[1];
        this.footPos[2] = carried[2];
        dirty = true;
      }
    }

    // 2. Smooth crouch eye-height transition with ceiling headroom safety & auto-crouch
    if (!this.flying && dt > 0) {
      if (this.autoDuckHold > 0) {
        this.autoDuckHold = Math.max(0, this.autoDuckHold - dt);
      }
      const holdCrouch =
        this.collision !== 'none' && this.actionActive('crouchHold', false);
      const wantCrouch = this.crouchToggle || holdCrouch;
      const standNeeded = this.standEyeHeight + HEAD_CLEARANCE;
      let headroom = Infinity;
      if (this.collision !== 'none' && (this.autoCrouch || this.crouching)) {
        const dest = this.autoCrouch ? (this.glide?.to ?? this.bookmarkTransition?.toPos) : undefined;
        const hk = this.probeKey(viewer, dest ? `${dest}` : '');
        if (hk === this.hrKey && !isViewerAnimating(viewer)) {
          headroom = this.hrVal;
        } else {
          headroom = this.measureHeadroom(viewer);
          if (dest) {
            const destH = this.measureHeadroom(viewer, dest[0], dest[1], dest[2]);
            if (destH < headroom) headroom = destH;
          }
          this.hrKey = hk;
          this.hrVal = headroom;
        }
      }
      const lowOverhead =
        this.autoCrouch && (headroom < standNeeded || this.autoDuckHold > 0);
      if (lowOverhead) {
        this.autoCrouched = true;
        this.crouching = true;
      } else {
        if (this.autoCrouched && headroom >= standNeeded) {
          this.autoCrouched = false;
        }
        if (wantCrouch) {
          this.crouching = true;
        } else if (this.crouching && headroom >= standNeeded) {
          this.crouching = false;
        }
      }
      let targetEye = this.crouching
        ? this.crouchEyeHeight
        : this.standEyeHeight;
      if (this.autoCrouch && headroom < standNeeded) {
        targetEye = Math.min(targetEye, Math.max(0.45, headroom - HEAD_CLEARANCE));
      }
      this.lastTargetEyeHeight = targetEye;
      if (Math.abs(this.currentEyeHeight - targetEye) > 1e-4) {
        const alpha = Math.min(1, dt * 14);
        this.currentEyeHeight += (targetEye - this.currentEyeHeight) * alpha;
        if (Math.abs(this.currentEyeHeight - targetEye) <= 1e-4) {
          this.currentEyeHeight = targetEye;
        }
        dirty = true;
      }
    }

    const altTurnMod = this.arrowKeys === 'turn' && this.altHeld();
    const act = (a: WalkthroughAction, alt = false) =>
      this.actionActive(a, alt);

    // 2b. Smooth keyboard turning & pitch adjustment (cancels bookmark transitions, preserves click-to-glide)
    if (dt > 0) {
      const turnAxis =
        (act('turnLeft', altTurnMod) ? 1 : 0) -
        (act('turnRight', altTurnMod) ? 1 : 0);
      const pitchAxis =
        (act('lookUp', altTurnMod) ? 1 : 0) -
        (act('lookDown', altTurnMod) ? 1 : 0);
      if (turnAxis !== 0 || pitchAxis !== 0) {
        this.bookmarkTransition = null;
        if (turnAxis !== 0) {
          this.yawDeg += turnAxis * this.turnSpeedDeg * dt;
        }
        if (pitchAxis !== 0) {
          this.pitchDeg = Math.max(
            -MAX_PITCH_DEG,
            Math.min(
              MAX_PITCH_DEG,
              this.pitchDeg +
                pitchAxis * this.turnSpeedDeg * PITCH_SPEED_SCALE * dt,
            ),
          );
        }
        dirty = true;
      }
    }

    // 3a. Active named camera bookmark transition (position + yaw/pitch ease-out)
    if (this.bookmarkTransition && dt > 0) {
      this.bookmarkTransition.elapsed += dt;
      const rawT = Math.min(
        1,
        this.bookmarkTransition.elapsed / this.bookmarkTransition.duration,
      );
      const t = 1 - (1 - rawT) ** 3;
      const bt = this.bookmarkTransition;
      this.footPos = [
        bt.fromPos[0] + (bt.toPos[0] - bt.fromPos[0]) * t,
        bt.fromPos[1] + (bt.toPos[1] - bt.fromPos[1]) * t,
        bt.fromPos[2] + (bt.toPos[2] - bt.fromPos[2]) * t,
      ];
      this.yawDeg = bt.fromYaw + bt.deltaYaw * t;
      this.pitchDeg = bt.fromPitch + (bt.toPitch - bt.fromPitch) * t;
      if (rawT >= 1) {
        this.bookmarkTransition = null;
        this.grounded = !this.flying;
        this.vy = 0;
        this.refreshStandingPlatform(viewer);
      }
      dirty = true;
    }

    // 3b. Active click/tap-to-glide transition
    if (this.glide && dt > 0) {
      this.glide.elapsed += dt;
      const rawT = Math.min(1, this.glide.elapsed / this.glide.duration);
      const t = 1 - (1 - rawT) ** 3;
      this.footPos = [
        this.glide.from[0] + (this.glide.to[0] - this.glide.from[0]) * t,
        this.glide.from[1] + (this.glide.to[1] - this.glide.from[1]) * t,
        this.glide.from[2] + (this.glide.to[2] - this.glide.from[2]) * t,
      ];
      if (rawT >= 1) {
        this.glide = null;
        this.grounded = true;
        this.vy = 0;
        this.refreshStandingPlatform(viewer);
      }
      dirty = true;
    }

    // 4. Keyboard movement with smooth exponential acceleration & deceleration
    if (dt > 0 && !this.bookmarkTransition) {
      const fwd =
        (act('forward', altTurnMod) ? 1 : 0) -
        (act('backward', altTurnMod) ? 1 : 0);
      const strafe =
        (act('strafeRight', altTurnMod) ? 1 : 0) -
        (act('strafeLeft', altTurnMod) ? 1 : 0);
      const lift =
        this.flying || this.collision === 'none'
          ? (act('flyUp') ? 1 : 0) - (act('flyDown') ? 1 : 0)
          : 0;
      const hasInput = fwd !== 0 || strafe !== 0 || lift !== 0;
      let targetVx = 0;
      let targetVy = 0;
      let targetVz = 0;
      if (hasInput) {
        this.glide = null;
        let speed = this.walkSpeed * (act('sprint') ? 2 : 1);
        if (this.crouching && !this.flying) speed *= 0.6;
        const hLen = Math.hypot(fwd, strafe) || 1;
        const nFwd = fwd / hLen;
        const nStrafe = strafe / hLen;
        const yaw = this.yawDeg * DEG2RAD;
        const sinY = Math.sin(yaw);
        const cosY = Math.cos(yaw);
        if (this.flying) {
          const pitch = this.pitchDeg * DEG2RAD;
          const cosP = Math.cos(pitch);
          const sinP = Math.sin(pitch);
          targetVx = (-sinY * cosP * nFwd + cosY * nStrafe) * speed;
          targetVy = (sinP * nFwd + lift) * speed;
          targetVz = (-cosY * cosP * nFwd - sinY * nStrafe) * speed;
        } else {
          targetVx = (-sinY * nFwd + cosY * nStrafe) * speed;
          targetVz = (-cosY * nFwd - sinY * nStrafe) * speed;
          targetVy = lift * speed;
        }
      }
      const rate = hasInput ? ACCEL_RATE : DECEL_RATE;
      const alpha = 1 - Math.exp(-rate * dt);
      this.velX += (targetVx - this.velX) * alpha;
      this.velY += (targetVy - this.velY) * alpha;
      this.velZ += (targetVz - this.velZ) * alpha;
      if (!hasInput && Math.hypot(this.velX, this.velY, this.velZ) < 0.01) {
        this.velX = this.velY = this.velZ = 0;
      }
      if (Math.hypot(this.velX, this.velY, this.velZ) > 1e-4) {
        if (this.flying) {
          this.footPos[0] += this.velX * dt;
          this.footPos[1] += this.velY * dt;
          this.footPos[2] += this.velZ * dt;
        } else {
          const prevX = this.footPos[0];
          const prevZ = this.footPos[2];
          this.moveBy(viewer, this.velX * dt, this.velY * dt, this.velZ * dt, dt);
          // Project stored horizontal momentum onto actual post-collision displacement
          // so pressing against a solid wall does not accumulate phantom velocity.
          if (Math.abs(this.velX * dt) > 1e-5 && Math.abs(this.footPos[0] - prevX) < Math.abs(this.velX * dt) * 0.25) {
            this.velX = (this.footPos[0] - prevX) / dt;
          }
          if (Math.abs(this.velZ * dt) > 1e-5 && Math.abs(this.footPos[2] - prevZ) < Math.abs(this.velZ * dt) * 0.25) {
            this.velZ = (this.footPos[2] - prevZ) / dt;
          }
        }
        dirty = true;
      }
    }

    // 5. Continuous vertical gravity & grounding when walking
    if (
      !this.flying &&
      this.collision !== 'none' &&
      !this.glide &&
      !this.bookmarkTransition &&
      dt > 0
    ) {
      if (this.stepVerticalPhysics(viewer, dt)) {
        dirty = true;
        this.verticalSettling = true;
      }
    }

    // 6. Optional proximity auto-open doors (also flush on settle / motion stop so idle never stalls below 0.12s)
    if (this.autoOpenRadius > 0 && dt > 0) {
      this.autoOpenAccum += dt;
      if (this.autoOpenAccum >= 0.12 || wasSettling || (wasMoving && !this.wtMoving())) {
        this.autoOpenAccum = 0;
        this.stepAutoOpenDoors(viewer);
      }
    }

    // 7. Pointer Lock / interact HUD hint (browser DOM only)
    this.updateInteractHud(viewer);

    if (dirty) {
      this.applyPoseToViewer(viewer);
    }

    // 8. Click-to-glide floor ring (projected after camera pose update for 0-frame lag)
    if (this.glideRing) {
      this.updateGlideRing(viewer, dt);
    }
    if (this.hoverPoint) {
      this.positionHoverRing(viewer);
    }
  }

  /**
   * Turns a clicked floor point into a comfortable glide endpoint:
   * 1. caps the hop at `max-glide-distance` (when set), and
   * 2. pushes the endpoint out of walls/cabinets so the body keeps
   *    `PLAYER_RADIUS + margin` clearance instead of parking the camera flush
   *    against them, then
   * 3. re-grounds it on the walkable surface under the adjusted point.
   */
  public resolveGlideDestination(
    viewer: any,
    dest: readonly [number, number, number],
  ): [number, number, number] {
    let [x, y, z] = dest;
    const fx = this.footPos[0];
    const fy = this.footPos[1];
    const fz = this.footPos[2];
    const hDist = Math.hypot(x - fx, z - fz);
    if (this.maxGlideDistance !== null && hDist > this.maxGlideDistance) {
      const k = this.maxGlideDistance / hDist;
      x = fx + (x - fx) * k;
      z = fz + (z - fz) * k;
      y = fy + (y - fy) * k;
      const reg = this.regroundGlidePoint(viewer?.meshes ?? [], viewer, x, y, z, dest[1]);
      y = reg[1];
    }
    const meshes: ReadonlyArray<any> = viewer?.meshes ?? [];
    if (this.collision === 'none' || meshes.length === 0) {
      return this.regroundGlidePoint(meshes, viewer, x, y, z, dest[1]);
    }
    const clearance = PLAYER_RADIUS + GLIDE_WALL_MARGIN;
    const lowProbe = Math.min(0.5, this.standEyeHeight * 0.45);
    const destHeadroom = this.autoCrouch
      ? this.measureHeadroom(viewer, x, y, z)
      : Infinity;
    const minCrawl = this.minAutoCrouchHeadroom();
    const glideEye =
      this.autoCrouch &&
      destHeadroom >= minCrawl &&
      destHeadroom < this.standEyeHeight + HEAD_CLEARANCE
        ? Math.min(this.crouchEyeHeight, Math.max(0.45, destHeadroom - HEAD_CLEARANCE))
        : this.standEyeHeight;
    const highProbe = Math.max(lowProbe + 0.15, glideEye - 0.12);
    // Each pass pushes out of the single deepest wall along its normal (by
    // perpendicular distance, so diagonal probes don't stack); corners resolve
    // over successive passes.
    for (let pass = 0; pass < 4; pass++) {
      let best = 0;
      let bnx = 0;
      let bnz = 0;
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const dx = Math.sin(a);
        const dz = Math.cos(a);
        for (const hOff of [lowProbe, highProbe]) {
          const h = raycastWalkthroughScene(
            meshes,
            [x, y + hOff, z],
            [dx, 0, dz],
            clearance * 1.5,
            'wall',
            viewer,
          );
          if (!h) continue;
          const nl = Math.hypot(h.normal[0], h.normal[2]);
          if (nl < 1e-6) continue;
          const nx = h.normal[0] / nl;
          const nz = h.normal[2] / nl;
          const perp = h.distance * Math.abs(dx * nx + dz * nz);
          const pen = clearance - perp;
          if (pen > best) {
            best = pen;
            bnx = nx;
            bnz = nz;
          }
        }
      }
      if (best < 1e-4) break;
      x += bnx * best;
      z += bnz * best;
    }
    return this.regroundGlidePoint(meshes, viewer, x, y, z, dest[1]);
  }

  private regroundGlidePoint(
    meshes: ReadonlyArray<any>,
    viewer: any,
    x: number,
    y: number,
    z: number,
    fallbackY: number,
  ): [number, number, number] {
    if (meshes.length === 0) return [x, y, z];
    const hit = raycastWalkthroughScene(
      meshes,
      [x, y + STEP_HEIGHT + 0.05, z],
      [0, -1, 0],
      STEP_HEIGHT + STEP_DROP + 0.1,
      'walkable',
      viewer,
    );
    return [x, hit ? hit.point[1] : Number.isFinite(y) ? y : fallbackY, z];
  }

  /**
   * Mouse wheel / trackpad scroll in walk & fly mode steps forward/backward
   * along the view heading (collision-aware), so mouse-only users can nudge
   * without WASD or pitching down. `wheel-move="false"` disables it.
   */
  private readonly onWheel = (e: WheelEvent): void => {
    if (this.mode === 'orbit') return;
    const attr = this.host.getAttribute?.('wheel-move');
    if (attr != null && isOffAttr(attr.trim().toLowerCase())) return;
    const v = this.host.viewer;
    if (!v) return;
    e.preventDefault?.();
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1;
    const step = Math.max(
      -WHEEL_STEP_M,
      Math.min(WHEEL_STEP_M, (-(e.deltaY || 0) * unit * WHEEL_STEP_M) / 100),
    );
    if (Math.abs(step) < 1e-4) return;
    this.glide = null;
    this.bookmarkTransition = null;
    const yaw = this.yawDeg * DEG2RAD;
    const pitch = this.flying ? this.pitchDeg * DEG2RAD : 0;
    const cp = Math.cos(pitch);
    this.moveBy(
      v,
      -Math.sin(yaw) * cp * step,
      this.flying ? Math.sin(pitch) * step : 0,
      -Math.cos(yaw) * cp * step,
    );
    this.applyPoseToViewer(v);
    if (this.autoOpenRadius > 0 || this.autoCrouch || !this.grounded) {
      this.wakeViewer(v, true);
    }
    v.render?.();
  };

  /** Applies horizontal + vertical displacement with optional wall-sliding & stair grounding. */
  public moveBy(
    viewer: any,
    dx: number,
    dy: number,
    dz: number,
    dt = 1 / 60,
  ): void {
    const meshes: ReadonlyArray<any> = viewer?.meshes ?? [];
    if (this.flying || this.collision === 'none' || meshes.length === 0) {
      this.footPos[0] += dx;
      this.footPos[1] += dy;
      this.footPos[2] += dz;
      return;
    }

    let remX = dx;
    let remZ = dz;
    // Scale wall probe heights to current/effective crouch height; if already
    // under a low ceiling, immediately probe at crouched height so the user is
    // never trapped while eyeHeight is still easing downward.
    const standNeeded = this.standEyeHeight + HEAD_CLEARANCE;
    const curHeadroom = this.autoCrouch ? this.measureHeadroom(viewer) : Infinity;
    const lowProbe = Math.min(0.5, this.currentEyeHeight * 0.45);
    const crouchHighProbe = Math.max(lowProbe + 0.15, this.crouchEyeHeight - 0.12);
    let highProbe = Math.max(lowProbe + 0.15, this.currentEyeHeight - 0.12);
    if (this.autoCrouch && curHeadroom < standNeeded) {
      this.autoCrouched = true;
      this.crouching = true;
      highProbe = Math.min(
        highProbe,
        Math.max(lowProbe + 0.05, Math.min(crouchHighProbe, curHeadroom - 0.06)),
      );
    }
    const castFan = (
      yOff: number,
      dirX: number,
      dirZ: number,
      probeDist: number,
    ): WalkthroughRayHit | null => {
      let best: WalkthroughRayHit | null = null;
      const yProbe = this.footPos[1] + yOff;
      for (const ang of [0, -0.45, 0.45]) {
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const h = raycastWalkthroughScene(
          meshes,
          [this.footPos[0], yProbe, this.footPos[2]],
          [dirX * ca - dirZ * sa, 0, dirX * sa + dirZ * ca],
          probeDist,
          'wall',
          viewer,
        );
        if (h && (!best || h.distance < best.distance)) best = h;
      }
      return best;
    };
    const prevX = this.footPos[0];
    const prevY = this.footPos[1];
    const prevZ = this.footPos[2];
    const minCrawl = this.minAutoCrouchHeadroom();
    const minDuckHeadroom = Math.max(
      minCrawl,
      this.crouchEyeHeight + HEAD_CLEARANCE * 0.5,
    );
    for (let pass = 0; pass < 2; pass++) {
      const stepLen = Math.hypot(remX, remZ);
      if (stepLen < 1e-6) break;
      const dirX = remX / stepLen;
      const dirZ = remZ / stepLen;
      const probeDist = PLAYER_RADIUS + stepLen;
      const lowHit = castFan(lowProbe, dirX, dirZ, probeDist);
      let highHit = castFan(highProbe, dirX, dirZ, probeDist);
      // Auto-duck through low doorways/headers: blocked only at standing head
      // height while low & crouched probes clear with usable headroom beyond.
      if (
        this.autoCrouch &&
        !lowHit &&
        highHit &&
        highProbe > crouchHighProbe + 1e-4
      ) {
        const crouchHit = castFan(crouchHighProbe, dirX, dirZ, probeDist);
        if (!crouchHit) {
          const pastD = highHit.distance + 0.05;
          const destH = Math.min(
            this.measureHeadroom(
              viewer,
              this.footPos[0] + remX,
              this.footPos[1],
              this.footPos[2] + remZ,
            ),
            this.measureHeadroom(
              viewer,
              this.footPos[0] + dirX * pastD,
              this.footPos[1],
              this.footPos[2] + dirZ * pastD,
            ),
          );
          if (destH >= minDuckHeadroom) {
            this.autoCrouched = true;
            this.crouching = true;
            this.autoDuckHold = 0.25;
            highProbe = crouchHighProbe;
            highHit = null;
          }
        }
      }
      const hit =
        lowHit && highHit
          ? lowHit.distance <= highHit.distance
            ? lowHit
            : highHit
          : lowHit || highHit;
      if (!hit) {
        this.footPos[0] += remX;
        this.footPos[2] += remZ;
        break;
      }
      const nLen = Math.hypot(hit.normal[0], hit.normal[2]) || 1;
      const nx = hit.normal[0] / nLen;
      const nz = hit.normal[2] / nLen;
      const advance = Math.max(0, hit.distance - PLAYER_RADIUS);
      this.footPos[0] += dirX * advance;
      this.footPos[2] += dirZ * advance;
      const leftLen = Math.max(0, stepLen - advance);
      const lx = dirX * leftLen;
      const lz = dirZ * leftLen;
      const into = lx * nx + lz * nz;
      if (into < 0) {
        remX = lx - into * nx;
        remZ = lz - into * nz;
      } else {
        remX = lx;
        remZ = lz;
      }
    }

    if (this.grounded) {
      // Downward raycast grounding + IBC stair-climbing (up to STEP_HEIGHT = 0.30m).
      const gHit = raycastWalkthroughScene(
        meshes,
        [this.footPos[0], this.footPos[1] + STEP_HEIGHT, this.footPos[2]],
        [0, -1, 0],
        STEP_HEIGHT + STEP_DROP,
        'walkable',
        viewer,
      );
      if (gHit) {
        const targetY = gHit.point[1];
        const alpha = Math.min(1, Math.max(0.25, dt * 16));
        this.footPos[1] += (targetY - this.footPos[1]) * alpha;
        this.recordStandingPlatform(gHit, viewer);
      } else if (this.gravity > 0) {
        this.grounded = false;
        this.standingMesh = null;
        this.standingLocalFoot = null;
      }
    }

    // Prevent shallow sloped ceilings/ramps from pushing the walker into an
    // unusable crawlspace wedge (< minCrawl) while still allowing exit.
    if (this.autoCrouch) {
      const nextH = this.measureHeadroom(viewer);
      if (nextH < minCrawl && nextH < curHeadroom - 1e-4) {
        this.footPos[0] = prevX;
        this.footPos[1] = prevY;
        this.footPos[2] = prevZ;
      }
    }
  }

  public onXRSessionEnd(viewer: any): void {
    if (this.mode !== 'orbit' && viewer) {
      this.applyPoseToViewer(viewer);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    this.deactivateWalkthrough();
    this.keys.clear();
    this.altEventHeld = false;
    this.activeTouches.clear();
    this.autoOpenedDoors.clear();
    this.manualDoors.clear();
    this.doorAnchors.clear();
    this.doorOpen.clear();
  }

  private getEyePoint(): [number, number, number] {
    return [
      this.footPos[0],
      this.footPos[1] + this.currentEyeHeight,
      this.footPos[2],
    ];
  }

  private getLookDirection(): [number, number, number] {
    const yaw = this.yawDeg * DEG2RAD;
    const pitch = this.pitchDeg * DEG2RAD;
    const cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }

  /**
   * Measures vertical clearance above `(x, y, z)` up to standing headroom.
   * Returns `Infinity` when overhead space is unobstructed or collision is off.
   */
  public measureHeadroom(
    viewer: any,
    x = this.footPos[0],
    y = this.footPos[1],
    z = this.footPos[2],
  ): number {
    const meshes: ReadonlyArray<any> = viewer?.meshes ?? [];
    if (this.collision === 'none' || meshes.length === 0) return Infinity;
    const originY = Math.min(STEP_HEIGHT + 0.02, this.standEyeHeight * 0.45);
    const maxDist = this.standEyeHeight - originY + HEAD_CLEARANCE + 0.05;
    if (maxDist <= 1e-4) return Infinity;
    const ceil = raycastWalkthroughScene(
      meshes,
      [x, y + originY, z],
      [0, 1, 0],
      maxDist,
      'solid',
      viewer,
    );
    return ceil ? originY + ceil.distance : Infinity;
  }

  private minAutoCrouchHeadroom(): number {
    return Math.min(MIN_AUTO_CROUCH_HEADROOM, this.crouchEyeHeight + HEAD_CLEARANCE);
  }

  private hasGlideHeadroom(
    viewer: any,
    p: readonly [number, number, number],
  ): boolean {
    if (this.collision === 'none' || !this.autoCrouch) return true;
    return this.measureHeadroom(viewer, p[0], p[1], p[2]) >= this.minAutoCrouchHeadroom();
  }

  private canStandUp(viewer: any): boolean {
    return this.measureHeadroom(viewer) >= this.standEyeHeight + HEAD_CLEARANCE;
  }

  private recordStandingPlatform(hit: WalkthroughRayHit, viewer: any): void {
    this.standingMesh = hit.mesh ?? null;
    if (this.standingMesh) {
      const wm = getMeshWorldMatrix(this.standingMesh, viewer);
      this.standingLocalFoot = invertAffineMat4Point(wm, this.footPos);
    } else {
      this.standingLocalFoot = null;
    }
  }

  private refreshStandingPlatform(viewer: any): void {
    const meshes: ReadonlyArray<any> = viewer?.meshes ?? [];
    if (!meshes.length) return;
    const gHit = raycastWalkthroughScene(
      meshes,
      [this.footPos[0], this.footPos[1] + STEP_HEIGHT, this.footPos[2]],
      [0, -1, 0],
      STEP_HEIGHT + STEP_DROP,
      'walkable',
      viewer,
    );
    if (gHit) this.recordStandingPlatform(gHit, viewer);
  }

  private stepVerticalPhysics(viewer: any, dt: number): boolean {
    const meshes: ReadonlyArray<any> = viewer?.meshes ?? [];
    if (meshes.length === 0) return false;

    if (this.grounded) {
      const gHit = raycastWalkthroughScene(
        meshes,
        [this.footPos[0], this.footPos[1] + STEP_HEIGHT, this.footPos[2]],
        [0, -1, 0],
        STEP_HEIGHT + STEP_DROP,
        'walkable',
        viewer,
      );
      if (gHit) {
        this.lastGroundY = gHit.point[1];
        const diff = gHit.point[1] - this.footPos[1];
        if (Math.abs(diff) > 1e-4) {
          this.footPos[1] += diff * Math.min(1, Math.max(0.35, dt * 16));
          this.recordStandingPlatform(gHit, viewer);
          return true;
        }
        this.recordStandingPlatform(gHit, viewer);
        return false;
      }
      if (this.gravity <= 0) return false;
      // Nothing walkable anywhere below (floor layer hidden via `layers-ui`,
      // walked off the edge of the site, hole in the model): hold height
      // instead of free-falling to the safety floor under the scene.
      if (!this.hasWalkableBelow(viewer, meshes)) {
        this.standingMesh = null;
        this.standingLocalFoot = null;
        return false;
      }
      this.grounded = false;
      this.standingMesh = null;
      this.standingLocalFoot = null;
    }

    // Airborne integration with gravity, ceiling bonk, and ground landing
    if (this.gravity > 0) {
      this.vy = Math.max(-25, this.vy - this.gravity * dt);
    }
    const dy = this.vy * dt;
    if (dy > 0) {
      const startY = this.footPos[1] + this.currentEyeHeight * 0.5;
      const probe = this.currentEyeHeight * 0.5 + HEAD_CLEARANCE + dy;
      const ceil = raycastWalkthroughScene(
        meshes,
        [this.footPos[0], startY, this.footPos[2]],
        [0, 1, 0],
        probe,
        'all',
        viewer,
      );
      if (ceil) {
        const maxFootY =
          ceil.point[1] - this.currentEyeHeight - HEAD_CLEARANCE;
        this.footPos[1] = Math.min(this.footPos[1] + dy, Math.max(this.footPos[1], maxFootY));
        this.vy = 0;
      } else {
        this.footPos[1] += dy;
      }
      return true;
    }

    const dropDist = Math.max(0.05, -dy) + 0.1;
    const gHit = raycastWalkthroughScene(
      meshes,
      [this.footPos[0], this.footPos[1] + 0.08, this.footPos[2]],
      [0, -1, 0],
      dropDist + 0.08,
      'walkable',
      viewer,
    );
    const nextY = this.footPos[1] + dy;
    if (gHit && nextY <= gHit.point[1] + 0.015) {
      this.footPos[1] = gHit.point[1];
      this.vy = 0;
      this.grounded = true;
      this.recordStandingPlatform(gHit, viewer);
      return true;
    }
    // Airborne over a void (e.g. jumped off an edge, floor hidden mid-air):
    // level out at the last floor height rather than sinking under the scene.
    if (
      !gHit &&
      this.lastGroundY !== null &&
      nextY <= this.lastGroundY &&
      !this.hasWalkableBelow(viewer, meshes)
    ) {
      this.footPos[1] = this.lastGroundY;
      this.vy = 0;
      this.grounded = true;
      return true;
    }
    // Clamp safety floor below scene bounds so open edges never drop to -Infinity
    const minFloorY = (viewer?.bounds?.min?.[1] ?? 0) - 10;
    if (nextY <= minFloorY) {
      this.footPos[1] = minFloorY;
      this.vy = 0;
      this.grounded = true;
      return true;
    }
    this.footPos[1] = nextY;
    return true;
  }

  /** True when any visible walkable surface lies below the feet (down to under the scene). */
  private hasWalkableBelow(viewer: any, meshes: ReadonlyArray<any>): boolean {
    const minY = (viewer?.bounds?.min?.[1] ?? this.footPos[1] - 50) - 1;
    const startY = this.footPos[1] + STEP_HEIGHT;
    const range = Math.max(STEP_HEIGHT + STEP_DROP, startY - minY);
    return (
      raycastWalkthroughScene(
        meshes,
        [this.footPos[0], startY, this.footPos[2]],
        [0, -1, 0],
        range,
        'walkable',
        viewer,
      ) !== null
    );
  }

  private static doorKey(target: WalkthroughInteractTarget): string {
    return target.targetNodeIndex >= 0
      ? `n:${target.targetNodeIndex}`
      : `m:${target.hit.meshName || target.hit.meshIndex}`;
  }

  private dispatchInteract(
    viewer: any,
    target: WalkthroughInteractTarget,
    fromAutoOpen = false,
  ): void {
    if (target.kind === 'door') {
      const k = WalkthroughController.doorKey(target);
      this.doorOpen.set(k, !this.doorOpen.get(k));
      if (!fromAutoOpen && this.autoOpenRadius > 0) {
        // The user takes ownership of this door until they walk away from it.
        this.autoOpenedDoors.delete(k);
        this.manualDoors.add(k);
      }
    }
    const detail = {
      meshName: target.hit.meshName,
      meshIndex: target.hit.meshIndex,
      nodeIndex: target.hit.nodeIndex,
      hitPoint: target.hit.point,
      normal: target.hit.normal,
      distance: target.hit.distance,
      kind: target.kind,
      label: target.label,
      targetNodeIndex: target.targetNodeIndex,
    };
    for (const plugin of getRegisteredPlugins()) {
      plugin.onMeshSelect?.(viewer, detail);
    }
    this.wakeViewer(viewer, true);
    if (typeof CustomEvent !== 'undefined') {
      if (!fromAutoOpen) {
        this.host.dispatchEvent?.(
          new CustomEvent('meshclick', {
            bubbles: true,
            composed: true,
            detail,
          }),
        );
      }
      this.host.dispatchEvent?.(
        new CustomEvent('walkthrough-interact', {
          bubbles: true,
          composed: true,
          detail: fromAutoOpen ? {...detail, fromAutoOpen: true} : detail,
        }),
      );
    }
  }

  private stepAutoOpenDoors(viewer: any): void {
    const meshes: ReadonlyArray<any> = viewer?.meshes ?? [];
    if (!meshes.length) return;
    const eye = this.getEyePoint();
    const seenTargets = new Map<
      string,
      {dist: number; target: WalkthroughInteractTarget}
    >();
    for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
      const mesh = meshes[mIdx];
      if (!mesh || mesh.visible === false || mesh.isPluginMesh) continue;
      const prims = mesh.primitives;
      const pos0 = Array.isArray(prims) && prims[0] ? resolvePrimitivePositions(mesh, prims[0]) : null;
      if (!pos0 || !pos0.length) continue;
      const p0Meta = getAttrCacheMeta(mesh, prims[0], 'position', pos0 as object);
      const b = getLocalBox(pos0 as ArrayLike<number> & object, p0Meta.ver, p0Meta.key);
      const cx = (b[0] + b[3]) * 0.5;
      const cy = (b[1] + b[4]) * 0.5;
      const cz = (b[2] + b[5]) * 0.5;
      const wm = getMeshWorldMatrix(mesh, viewer);
      const wp = transformPointMat4(wm, [cx, cy, cz]);
      const liveDist = Math.hypot(wp[0] - eye[0], wp[1] - eye[1], wp[2] - eye[2]);
      // +1 m slack: an open door's slab center can sit well away from its
      // closed position; the anchor below gives the real distance.
      if (liveDist > this.autoOpenRadius * 1.65 + 1) continue;
      const fakeHit: WalkthroughRayHit = {
        distance: liveDist,
        point: wp,
        normal: [0, 0, 1],
        meshName: String(mesh.name ?? ''),
        meshIndex: mIdx,
        nodeIndex: typeof mesh.nodeIndex === 'number' ? mesh.nodeIndex : -1,
        walkable: false,
        mesh,
      };
      const target = findInteractiveTarget(fakeHit, viewer.gltf);
      if (!target || target.kind !== 'door') continue;
      const key = WalkthroughController.doorKey(target);
      let anchor = this.doorAnchors.get(key);
      if (!anchor) {
        anchor = [wp[0], wp[1], wp[2]];
        this.doorAnchors.set(key, anchor);
      }
      const dist = Math.hypot(anchor[0] - eye[0], anchor[1] - eye[1], anchor[2] - eye[2]);
      if (dist > this.autoOpenRadius * 1.65) continue;
      const prev = seenTargets.get(key);
      if (!prev || dist < prev.dist) {
        seenTargets.set(key, {dist, target});
      }
    }
    // Release manual ownership once the walker has left the door's zone.
    for (const key of Array.from(this.manualDoors)) {
      const entry = seenTargets.get(key);
      if (!entry || entry.dist > this.autoOpenRadius * 1.5) {
        this.manualDoors.delete(key);
      }
    }
    // Open doors entered within radius
    for (const [key, entry] of seenTargets) {
      if (
        entry.dist <= this.autoOpenRadius &&
        !this.autoOpenedDoors.has(key) &&
        !this.manualDoors.has(key) &&
        !this.doorOpen.get(key)
      ) {
        this.autoOpenedDoors.set(key, entry.target);
        this.dispatchInteract(viewer, entry.target, true);
      }
    }
    // Close previously auto-opened doors once walker moves clear (> 1.5x radius)
    for (const [key, savedTarget] of Array.from(this.autoOpenedDoors)) {
      const entry = seenTargets.get(key);
      if (!entry || entry.dist > this.autoOpenRadius * 1.5) {
        this.autoOpenedDoors.delete(key);
        if (this.doorOpen.get(key)) {
          this.dispatchInteract(viewer, entry?.target ?? savedTarget, true);
        }
      }
    }
  }

  private get uiMountRoot(): HTMLElement {
    return (
      (this.host as unknown as {uiRoot?: HTMLElement}).uiRoot ?? this.host
    );
  }

  private isPointerLocked(): boolean {
    if (typeof document === 'undefined') return false;
    const ple = document.pointerLockElement;
    if (!ple) return false;
    const canvas = this.host.viewer?.canvas;
    return Boolean(
      ple === canvas ||
        ple === this.host ||
        this.host.contains?.(ple) ||
        (this.host as unknown as {shadowRoot?: ShadowRoot | null}).shadowRoot
          ?.contains?.(ple),
    );
  }

  private updateInteractHud(viewer: any): void {
    const mount = this.uiMountRoot;
    if (typeof document === 'undefined' || !mount.appendChild) return;
    const locked = this.isPointerLocked();
    const k = this.probeKey(
      viewer,
      `${locked}|${this.yawDeg}|${this.pitchDeg}|${this.currentEyeHeight}|${this.interactDistance}`,
    );
    if (k === this.hudKey && !isViewerAnimating(viewer)) return;
    this.hudKey = k;
    let promptText = '';
    if (locked && Array.isArray(viewer?.meshes)) {
      const hit = raycastWalkthroughScene(
        viewer.meshes,
        this.getEyePoint(),
        this.getLookDirection(),
        this.interactDistance,
        'all',
        viewer,
      );
      const target = findInteractiveTarget(hit, viewer.gltf);
      promptText = target ? `[E] ${target.label}` : '+';
    }
    if (!promptText) {
      this.removeHud();
      return;
    }
    this.hudEl ??= this.mountOverlay(
      mount,
      'hud',
      'top:50%;left:50%;transform:translate(-50%,-50%);z-index:25;pointer-events:none;color:#f8fafc;font:600 12px/1.3 system-ui,sans-serif;text-shadow:0 1px 3px rgba(0,0,0,.85)',
    );
    if (this.lastHudText !== promptText) {
      this.lastHudText = promptText;
      this.hudEl.textContent = promptText;
    }
  }

  private mountOverlay(mount: any, suffix: string, css: string): HTMLDivElement {
    const el = document.createElement('div');
    el.setAttribute(`data-tl-walkthrough-${suffix}`, '');
    el.style.cssText = `position:absolute;${css}`;
    mount.appendChild(el);
    return el;
  }

  private removeHud(): void {
    this.hudEl?.remove?.();
    this.hudEl = null;
    this.lastHudText = '';
  }

  private updateGlideRing(viewer: any, dt: number): void {
    if (!this.glideRing) return;
    this.glideRing.elapsed += Math.max(0, dt);
    const t = this.glideRing.elapsed / this.glideRing.duration;
    if (t >= 1) {
      this.glideRing = null;
      this.removeGlideRing();
      return;
    }
    const mount = this.uiMountRoot;
    if (typeof document === 'undefined' || !mount.appendChild) return;
    const proj = viewer?.projectPointToScreen?.(this.glideRing.point);
    if (!proj || !proj.visible) {
      if (this.ringEl) this.ringEl.style.display = 'none';
      return;
    }
    this.ringEl ??= this.mountOverlay(
      mount,
      'ring',
      'left:0;top:0;width:44px;height:44px;border-radius:50%;border:2px solid rgba(56,189,248,.92);box-shadow:0 0 10px rgba(56,189,248,.45),inset 0 0 6px rgba(56,189,248,.25);pointer-events:none;z-index:24;box-sizing:border-box',
    );
    const scale = 0.65 + 0.55 * (1 - (1 - t) ** 2);
    const opacity = Math.max(0, 1 - t ** 1.6);
    this.ringEl.style.display = '';
    this.ringEl.style.transform = `translate(${proj.x.toFixed(1)}px,${proj.y.toFixed(1)}px) translate(-50%,-50%) scale(${scale.toFixed(3)},${(scale * 0.55).toFixed(3)})`;
    this.ringEl.style.opacity = opacity.toFixed(3);
  }

  private removeGlideRing(): void {
    this.ringEl?.remove?.();
    this.ringEl = null;
  }

  /**
   * Pre-click hover affordance: while the mouse moves over a walkable floor in
   * walk mode, show a faint floor ring where a click would glide to
   * (Matterport-style). rAF-throttled; `hover-ring="false"` disables it.
   */
  private scheduleHoverRing(e: PointerEvent): void {
    const attr = this.host.getAttribute?.('hover-ring');
    // `pointermove` is bound on `window`: only hover over this viewer's canvas
    // (not overlays such as bookmark/layer panels or other page content).
    const canvas = this.host.viewer?.canvas;
    const origin = e.composedPath?.()[0] ?? e.target;
    if (
      e.pointerType !== 'mouse' ||
      !canvas ||
      origin !== canvas ||
      this.flying ||
      (attr != null && attr.trim().toLowerCase() === 'false')
    ) {
      this.clearHoverRing();
      return;
    }
    this.hoverClient = [e.clientX, e.clientY];
    if (this.hoverRaf !== null) return;
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16) as unknown as number;
    this.hoverRaf = raf(() => {
      this.hoverRaf = null;
      const v = this.host.viewer;
      const xy = this.hoverClient;
      if (!v || !xy || this.mode === 'orbit' || this.dragging) {
        this.clearHoverRing();
        return;
      }
      const hit = this.pickScreenPoint(v, xy[0], xy[1]);
      const mIdx = typeof hit?.meshIndex === 'number' ? hit.meshIndex : -1;
      const meshObj = mIdx >= 0 ? v.meshes?.[mIdx] : undefined;
      const ok =
        hit &&
        Array.isArray(hit.hitPoint) &&
        isWalkableSurfaceForGlide(hit, meshObj, v);
      if (!ok || !this.hasGlideHeadroom(v, hit.hitPoint)) {
        this.clearHoverRing();
        return;
      }
      this.hoverPoint = [hit.hitPoint[0], hit.hitPoint[1] + 0.01, hit.hitPoint[2]];
      this.positionHoverRing(v);
    });
  }

  private positionHoverRing(viewer: any): void {
    const mount = this.uiMountRoot;
    if (!this.hoverPoint || typeof document === 'undefined' || !mount.appendChild) {
      return;
    }
    const proj = viewer?.projectPointToScreen?.(this.hoverPoint);
    if (!proj || !proj.visible || this.glideRing) {
      if (this.hoverRingEl) this.hoverRingEl.style.display = 'none';
      return;
    }
    this.hoverRingEl ??= this.mountOverlay(
      mount,
      'hover-ring',
      'left:0;top:0;width:40px;height:40px;border-radius:50%;border:2px solid rgba(255,255,255,.7);box-shadow:0 0 6px rgba(15,23,42,.35);pointer-events:none;z-index:23;box-sizing:border-box;opacity:.75',
    );
    this.hoverRingEl.style.display = '';
    this.hoverRingEl.style.transform = `translate(${proj.x.toFixed(1)}px,${proj.y.toFixed(1)}px) translate(-50%,-50%) scale(1,0.55)`;
  }

  private clearHoverRing(): void {
    this.hoverPoint = null;
    this.hoverClient = null;
    if (this.hoverRingEl) this.hoverRingEl.style.display = 'none';
  }

  private readonly onBookmarksWheel = (e: WheelEvent): void => {
    const el = this.bookmarksEl;
    if (!el || !(el.scrollWidth > el.clientWidth)) return;
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1;
    const dx = (e.deltaX || 0) * unit;
    const dy = (e.deltaY || 0) * unit;
    if (Math.abs(dy) > Math.abs(dx)) {
      el.scrollLeft += dy;
      e.preventDefault?.();
      e.stopPropagation?.();
    } else if (dx !== 0) {
      e.stopPropagation?.();
    }
  };

  private renderBookmarksUi(): void {
    const mount = this.uiMountRoot;
    if (
      !this.showBookmarksUi ||
      this.mode === 'orbit' ||
      this.bookmarks.length === 0 ||
      typeof document === 'undefined' ||
      !mount.appendChild
    ) {
      this.removeBookmarksUi();
      return;
    }
    if (!this.bookmarksEl) {
      this.bookmarksEl = this.mountOverlay(
        mount,
        'bookmarks',
        'left:50%;bottom:12px;transform:translateX(-50%);z-index:26;display:flex;flex-wrap:nowrap;justify-content:flex-start;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-ms-overflow-style:none;-webkit-overflow-scrolling:touch;box-sizing:border-box;gap:6px;max-width:92%;padding:6px 8px;border-radius:999px;background:rgba(15,23,42,.72);backdrop-filter:blur(8px);border:1px solid rgba(148,163,184,.28)',
      );
      this.bookmarksEl.addEventListener?.(
        'wheel',
        this.onBookmarksWheel as EventListener,
        {passive: false},
      );
    }
    while (this.bookmarksEl.firstChild) {
      this.bookmarksEl.removeChild(this.bookmarksEl.firstChild);
    }
    let activeBtn: HTMLButtonElement | null = null;
    for (let i = 0; i < this.bookmarks.length; i++) {
      const bm = this.bookmarks[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = bm.name;
      btn.setAttribute('data-bookmark-index', String(i));
      const active = i === this.activeBookmarkIndex;
      btn.style.cssText = `flex:0 0 auto;cursor:pointer;border:1px solid ${active ? 'rgba(56,189,248,.9)' : 'rgba(148,163,184,.3)'};background:${active ? 'rgba(56,189,248,.22)' : 'rgba(30,41,59,.65)'};color:#f8fafc;border-radius:999px;padding:4px 10px;font:500 12px/1.2 system-ui,sans-serif;white-space:nowrap`;
      btn.addEventListener?.('click', (ev: Event) => {
        ev.stopPropagation?.();
        this.goToBookmark(i);
      });
      this.bookmarksEl.appendChild(btn);
      if (active) activeBtn = btn;
    }
    if (activeBtn) {
      const left = Math.max(
        0,
        (activeBtn.offsetLeft || 0) -
          ((this.bookmarksEl.clientWidth || 0) - (activeBtn.offsetWidth || 0)) * 0.5,
      );
      if (typeof this.bookmarksEl.scrollTo === 'function') {
        this.bookmarksEl.scrollTo({left, behavior: 'smooth'});
      } else {
        this.bookmarksEl.scrollLeft = left;
      }
    }
    this.syncBookmarksBottomInset(mount);
  }

  private syncBookmarksBottomInset(mount: HTMLElement): void {
    const el = this.bookmarksEl;
    if (!el || this.disposed) return;
    const measure = (node: HTMLElement) =>
      node.offsetHeight ||
      (typeof node.getBoundingClientRect === 'function'
        ? node.getBoundingClientRect()?.height
        : 0) ||
      0;
    if (this.bookmarksMount && this.bookmarksMount !== mount) {
      this.bookmarksMount.style?.removeProperty?.('--tl-bottom-inset');
    }
    const rawH = measure(el);
    mount.style?.setProperty?.(
      '--tl-bottom-inset',
      `${Math.max(44, Math.ceil(rawH || 44)) + 8}px`,
    );
    this.bookmarksMount = mount;
    if (rawH > 0) {
      if (
        this.bookmarksInsetRaf !== null &&
        typeof cancelAnimationFrame === 'function'
      ) {
        cancelAnimationFrame(this.bookmarksInsetRaf);
      }
      this.bookmarksInsetRaf = null;
    } else if (
      this.bookmarksInsetRaf === null &&
      typeof requestAnimationFrame === 'function'
    ) {
      this.bookmarksInsetRaf = requestAnimationFrame(() => {
        this.bookmarksInsetRaf = null;
        if (this.disposed || !this.bookmarksEl) return;
        const h = measure(this.bookmarksEl) || 44;
        mount.style?.setProperty?.(
          '--tl-bottom-inset',
          `${Math.max(44, Math.ceil(h)) + 8}px`,
        );
      });
    }
  }

  private removeBookmarksUi(): void {
    if (
      this.bookmarksInsetRaf !== null &&
      typeof cancelAnimationFrame === 'function'
    ) {
      cancelAnimationFrame(this.bookmarksInsetRaf);
    }
    this.bookmarksInsetRaf = null;
    const mount =
      this.bookmarksMount ??
      (this.bookmarksEl?.parentElement as HTMLElement | null) ??
      null;
    mount?.style?.removeProperty?.('--tl-bottom-inset');
    this.bookmarksMount = null;
    this.bookmarksEl?.removeEventListener?.(
      'wheel',
      this.onBookmarksWheel as EventListener,
    );
    this.bookmarksEl?.remove?.();
    this.bookmarksEl = null;
  }

  private applyWalkFovToViewer(v: any): void {
    if (!v || this.mode === 'orbit' || typeof v.setFieldOfView !== 'function') {
      return;
    }
    if (this.walkFov !== null) {
      if (this.savedFov === null && typeof v.getFieldOfView === 'function') {
        this.savedFov = v.getFieldOfView();
      }
      v.setFieldOfView(this.walkFov);
    } else if (this.savedFov !== null) {
      v.setFieldOfView(this.savedFov);
      this.savedFov = null;
    }
  }

  private syncFromAttributes(
    applyNow: boolean,
    changedAttrs?: ReadonlySet<string>,
  ): void {
    const getA = (k: string) => this.host.getAttribute?.(k);
    const has = (k: string) => !applyNow || !changedAttrs || changedAttrs.has(k);
    let poseDirty = false;
    let fovDirty = false;
    let bookmarksDirty = false;

    if (has('eye-height') || has('crouch-height')) {
      const prevStandEye = this.standEyeHeight;
      const prevEye = this.currentEyeHeight;
      const prevCrouch = this.crouchEyeHeight;
      const nextStandEye = parseLengthMeters(getA('eye-height'), DEFAULT_EYE_HEIGHT, 0.4, 4.0);
      this.standEyeHeight = nextStandEye;
      this.crouchEyeHeight = parseLengthMeters(
        getA('crouch-height'),
        Math.min(1.05, Math.max(0.4, nextStandEye * 0.64)),
        0.35,
        Math.max(0.4, nextStandEye - 0.1),
      );
      if (!this.crouching) {
        this.currentEyeHeight = nextStandEye;
      } else if (this.crouchEyeHeight !== prevCrouch) {
        this.currentEyeHeight = this.crouchEyeHeight;
      }
      if (nextStandEye !== prevStandEye) {
        const saved = customBookmarkInputs.get(this);
        if (saved) {
          this.bookmarks = [];
          for (const b of saved) {
            const nb = normalizeBookmark(b, undefined, undefined, nextStandEye);
            if (nb) this.bookmarks.push(nb);
          }
          bookmarksDirty = true;
        } else if (this.host.viewer?.gltf) {
          this.bookmarks = extractWalkthroughBookmarks(
            this.host.viewer.gltf,
            this.host.viewer.worldMatrices,
            nextStandEye,
          );
          bookmarksDirty = true;
        }
      }
      if (
        !this.flying &&
        this.collision !== 'none' &&
        this.autoCrouch &&
        this.host.viewer
      ) {
        const headroom = this.measureHeadroom(this.host.viewer);
        if (headroom < this.standEyeHeight + HEAD_CLEARANCE) {
          this.currentEyeHeight = Math.min(
            this.currentEyeHeight,
            Math.max(0.45, headroom - HEAD_CLEARANCE),
          );
        }
      }
      if (this.currentEyeHeight !== prevEye) poseDirty = true;
    }
    const hasA = (k: string) => Boolean(this.host.hasAttribute?.(k));
    const lowA = (k: string) => getA(k)?.trim().toLowerCase() ?? '';
    const takeA = (k: string, lower = false): string | null | undefined => {
      if (!has(k)) return undefined;
      const t = getA(k)?.trim();
      const raw = t == null ? null : lower ? t.toLowerCase() : t;
      const changed =
        !applyNow ||
        Boolean(changedAttrs?.has(k)) ||
        raw !== (this.lastAttrs.get(k) ?? null);
      this.lastAttrs.set(k, raw);
      return changed ? raw : undefined;
    };
    if (has('walk-speed')) {
      this.walkSpeed = parseSpeedMps(getA('walk-speed'), DEFAULT_WALK_SPEED);
    }
    const rawArrow = takeA('arrow-keys', true);
    if (rawArrow !== undefined) {
      const nextArrow = parseArrowKeysMode(rawArrow);
      if (nextArrow !== this.arrowKeys) {
        this.arrowKeys = nextArrow;
        this.rebuildBindings();
      }
    }
    const rawTurn = takeA('turn-speed');
    if (rawTurn !== undefined) this.turnSpeedDeg = parseTurnSpeedDeg(rawTurn);
    const rawKbAttr = takeA('key-bindings');
    if (rawKbAttr !== undefined) {
      if (!rawKbAttr) {
        if (Object.keys(this.customKeyBindings).length) this.setKeyBindings(null);
      } else {
        try {
          const parsed = JSON.parse(rawKbAttr);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            this.setKeyBindings(parsed as WalkthroughKeyBindingsInput);
          }
        } catch {
          // Silently ignore malformed JSON in key-bindings attribute.
        }
      }
    }
    if (has('max-glide-distance')) {
      const maxGlideRaw = getA('max-glide-distance')?.trim();
      const maxGlide = maxGlideRaw ? parseLengthMeters(maxGlideRaw, 0) : 0;
      this.maxGlideDistance = Number.isFinite(maxGlide) && maxGlide > 0 ? maxGlide : null;
    }
    const rawFovAttr = takeA('walk-fov', true);
    if (rawFovAttr !== undefined) {
      const prevFov = this.walkFov;
      if (rawFovAttr === 'inherit' || rawFovAttr === 'none' || rawFovAttr === 'off') {
        this.walkFov = null;
      } else if (rawFovAttr) {
        const fn = Number(rawFovAttr.replace(/deg$/i, ''));
        this.walkFov =
          Number.isFinite(fn) && fn > 0
            ? Math.max(12, Math.min(MAX_WALK_FOV, fn))
            : DEFAULT_WALK_FOV;
      } else {
        this.walkFov = hasA('field-of-view') ? null : DEFAULT_WALK_FOV;
      }
      if (changedAttrs?.has('walk-fov') || this.walkFov !== prevFov) fovDirty = true;
    }
    const numA = (k: string, cur: number, def: number, max: number) => {
      const r = getA(k)?.trim();
      if (!r) return def;
      const n = Number(r);
      return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : cur;
    };
    if (has('bookmarks-ui')) {
      const prevBm = this.showBookmarksUi;
      this.showBookmarksUi = hasA('bookmarks-ui') && !isOffAttr(lowA('bookmarks-ui'));
      if (changedAttrs?.has('bookmarks-ui') || this.showBookmarksUi !== prevBm) {
        bookmarksDirty = true;
      }
    }
    if (has('jump-speed')) this.jumpSpeed = numA('jump-speed', this.jumpSpeed, 4.6, 15);
    if (has('gravity')) this.gravity = numA('gravity', this.gravity, 9.81, 30);
    if (has('interact-distance')) {
      this.interactDistance = parseLengthMeters(getA('interact-distance'), 2.8, 0.5, 12);
    }
    if (has('auto-open-doors')) {
      const rawAuto = lowA('auto-open-doors');
      this.autoOpenRadius =
        !hasA('auto-open-doors') || isOffAttr(rawAuto)
          ? 0
          : parseLengthMeters(rawAuto, 1.6, 0.5, 6);
    }
    if (has('auto-crouch')) {
      this.autoCrouch = !hasA('auto-crouch') || !isOffAttr(lowA('auto-crouch'));
      if (!this.autoCrouch && this.autoCrouched) {
        this.autoCrouched = false;
        this.autoDuckHold = 0;
        const holdCrouch =
          this.collision !== 'none' && this.actionActive('crouchHold', false);
        if (!this.crouchToggle && !holdCrouch && this.canStandUp(this.host.viewer)) {
          this.crouching = false;
          this.currentEyeHeight = this.standEyeHeight;
          poseDirty = true;
        }
      }
    }
    if (has('collision')) {
      this.collision = lowA('collision') === 'none' ? 'none' : 'auto';
    }

    const rawStart = takeA('camera-start');
    const start = rawStart !== undefined ? parseCameraStart(rawStart) : null;
    if (start) {
      this.footPos = [...start.position];
      if (start.yawDeg !== undefined) this.yawDeg = start.yawDeg;
      if (start.pitchDeg !== undefined) this.pitchDeg = start.pitchDeg;
      this.stopMotion();
      this.lastGroundY = null;
      this.initializedPose = true;
      if (applyNow) {
        if (this.host.viewer) this.refreshStandingPlatform(this.host.viewer);
        poseDirty = true;
      }
    }

    const rawNav = takeA('navigation', true);
    const navChanged = applyNow && rawNav !== undefined;
    const wantMode: WalkthroughNavigationMode =
      rawNav === undefined
        ? this.mode
        : rawNav === 'fly'
          ? 'fly'
          : rawNav === 'walkthrough'
            ? 'walkthrough'
            : 'orbit';

    if (has('eye-height') || has('crouch-height') || has('auto-crouch') || has('collision')) {
      this.syncTargetEye();
    }

    if (applyNow) {
      if (navChanged) {
        this.setNavigationMode(wantMode);
      }
      if (this.mode !== 'orbit' && this.host.viewer) {
        if (fovDirty) {
          this.applyWalkFovToViewer(this.host.viewer);
        }
        if (poseDirty) this.applyPoseToViewer(this.host.viewer);
        if (
          poseDirty ||
          [
            'gravity',
            'interact-distance',
            'auto-open-doors',
            'auto-crouch',
            'collision',
            'collision-max-mesh-tris',
          ].some(has)
        ) {
          this.wakeViewer(undefined, true);
        }
      }
      if (bookmarksDirty || navChanged) {
        this.renderBookmarksUi();
      }
    } else if (wantMode !== 'orbit') {
      this.mode = wantMode;
      this.flying = wantMode === 'fly';
      if (this.host.viewer) this.activateWalkthrough(this.host.viewer);
    }
  }

  private initStartPose(
    viewer: any,
    force: boolean,
    handoffOrbit?: {theta: number; phi: number; turntableRad: number} | null,
  ): void {
    if (this.initializedPose && !force) return;
    const start = parseCameraStart(this.host.getAttribute?.('camera-start'));
    const seed = start ?? this.bookmarks[0];
    if (seed) {
      this.footPos = [...seed.position];
      if (seed.yawDeg !== undefined) this.yawDeg = seed.yawDeg;
      if (seed.pitchDeg !== undefined) this.pitchDeg = seed.pitchDeg;
      if (!start) {
        this.activeBookmarkIndex = 0;
        this.grounded = !this.flying;
      }
      this.refreshStandingPlatform(viewer);
    } else {
      if (viewer?.bounds?.center) {
        const c = viewer.bounds.center;
        const minY = viewer.bounds.min ? viewer.bounds.min[1] : 0;
        const maxY = viewer.bounds.max ? viewer.bounds.max[1] : minY + 3.0;
        this.footPos = [c[0], minY, c[2]];
        // Cast downward from above the scene bounds to minY so sloped terrain,
        // basements, or foundation skirts below y=0 do not trap the start pose
        // underground.
        const rayStartY = Math.max(minY + 1.5, maxY + 0.5);
        const rayDist = Math.max(3.0, rayStartY - minY + 1.0);
        const hit = raycastWalkthroughScene(
          viewer.meshes ?? [],
          [c[0], rayStartY, c[2]],
          [0, -1, 0],
          rayDist,
          'walkable',
          viewer,
        );
        if (hit) {
          this.footPos[1] = hit.point[1];
          this.recordStandingPlatform(hit, viewer);
        }
      }
      const rawOrbit = handoffOrbit ?? viewer?.getCameraOrbit?.();
      const turntableRad =
        handoffOrbit?.turntableRad ??
        (typeof viewer?.turntableRotation === 'number' &&
        Number.isFinite(viewer.turntableRotation)
          ? viewer.turntableRotation
          : 0);
      if (rawOrbit && Number.isFinite(rawOrbit.theta)) {
        const yaw = (rawOrbit.theta - turntableRad) * RAD2DEG;
        this.yawDeg = yaw === 0 ? 0 : yaw;
      }
      if (this.flying && rawOrbit && Number.isFinite(rawOrbit.phi)) {
        const pitch = Math.max(
          -MAX_PITCH_DEG,
          Math.min(MAX_PITCH_DEG, rawOrbit.phi * RAD2DEG - 90),
        );
        this.pitchDeg = pitch === 0 ? 0 : pitch;
      } else {
        this.pitchDeg = 0;
      }
    }
    this.initializedPose = true;
  }

  private activateWalkthrough(viewerOverride?: any): void {
    const v = viewerOverride ?? this.host.viewer;
    if (v) {
      if (this.savedInteractive === null && typeof v.isInteractive === 'function') {
        this.savedInteractive = v.isInteractive();
      }
      let handoffOrbit: {theta: number; phi: number; turntableRad: number} | null = null;
      if (this.savedOrbit === null) {
        const orbit = v.getCameraOrbit?.();
        const turntableRad =
          typeof v.turntableRotation === 'number' && Number.isFinite(v.turntableRotation)
            ? v.turntableRotation
            : 0;
        if (orbit && [orbit.theta, orbit.phi, orbit.radius].every(Number.isFinite)) {
          const t = v.getTarget?.();
          this.savedOrbit = {
            target: Array.isArray(t) ? [t[0], t[1], t[2]] : null,
            thetaDeg: orbit.theta * RAD2DEG,
            phiDeg: orbit.phi * RAD2DEG,
            distance: orbit.radius,
          };
          handoffOrbit = {theta: orbit.theta, phi: orbit.phi, turntableRad};
        }
      }
      v.setInteractive?.(false);
      // The turntable spins the world about the camera target, which walk/fly
      // moves every frame: pause auto-rotate and square the model up.
      if (this.savedAutoRotate === null && typeof v.getAutoRotate === 'function') {
        this.savedAutoRotate = Boolean(v.getAutoRotate());
      }
      v.setAutoRotate?.(false);
      v.resetTurntableRotation?.(0);
      this.applyWalkFovToViewer(v);
      this.initStartPose(v, false, handoffOrbit);
      this.syncTargetEye();
      this.applyPoseToViewer(v);
      this.wakeViewer(v, true);
    }
    this.attachInputListeners();
    this.renderBookmarksUi();
  }

  private deactivateWalkthrough(): void {
    this.detachInputListeners();
    this.removeHud();
    this.removeBookmarksUi();
    this.keys.clear();
    this.altEventHeld = false;
    this.stopMotion();
    this.clearHoverRing();
    this.hoverRingEl?.remove?.();
    this.hoverRingEl = null;
    this.crouching = this.crouchToggle = this.autoCrouched = false;
    this.autoDuckHold = 0;
    this.currentEyeHeight = this.standEyeHeight;
    this.syncTargetEye();
    this.needsSettleStep = this.verticalSettling = false;
    const v = this.host.viewer;
    if (v) {
      if (this.savedFov !== null && typeof v.setFieldOfView === 'function') {
        v.setFieldOfView(this.savedFov);
        this.savedFov = null;
      }
      if (this.savedInteractive !== null) {
        v.setInteractive?.(this.savedInteractive);
        this.savedInteractive = null;
      }
      if (this.savedAutoRotate !== null) {
        v.setAutoRotate?.(this.savedAutoRotate);
        this.savedAutoRotate = null;
      }
      // Return to the orbit view the user left, so Orbit is never stranded at
      // a walk pose (e.g. underneath the scene after a fall).
      const o = this.savedOrbit;
      if (o) {
        if (o.target) v.setTarget?.(o.target[0], o.target[1], o.target[2]);
        else if (typeof v.clearTarget === 'function') v.clearTarget();
        else v.setTarget?.(null);
        v.setCamera?.(o.thetaDeg, o.phiDeg, o.distance);
        v.jumpCameraToGoal?.({render: false});
        v.requestRender?.();
      }
    }
    this.savedOrbit = null;
    this.lastGroundY = null;
  }

  private applyPoseToViewer(viewer: any): void {
    if (!viewer || typeof viewer.setCamera !== 'function') return;
    const eye = this.getEyePoint();
    if (!this.distanceCalibrated) {
      const probeD = Math.max(0.5, (viewer.bounds?.radius || 2) * 0.5);
      viewer.setCamera(this.yawDeg, 90 + this.pitchDeg, probeD);
      viewer.jumpCameraToGoal?.({render: false});
      const orbit = viewer.getCameraOrbit?.();
      this.actualDistance =
        orbit && Number.isFinite(orbit.radius) && orbit.radius > 0
          ? orbit.radius
          : probeD;
      this.distanceCalibrated = true;
    }
    const finalPose = computeCameraPoseFromEye(
      eye,
      this.yawDeg,
      this.pitchDeg,
      this.actualDistance,
    );
    viewer.setTarget?.(
      finalPose.target[0],
      finalPose.target[1],
      finalPose.target[2],
    );
    viewer.setCamera(finalPose.thetaDeg, finalPose.phiDeg, finalPose.distance);
    viewer.jumpCameraToGoal?.({render: false});
    viewer.requestRender?.();
  }

  private readonly onPointerLockChange = (): void => {
    if (this.mode !== 'orbit' && !this.disposed) this.wakeViewer(undefined, true);
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.mode === 'orbit') return;
    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, {x: e.clientX, y: e.clientY});
      if (this.activeTouches.size === 2) {
        const pts = Array.from(this.activeTouches.values());
        this.lastPinchY = (pts[0].y + pts[1].y) * 0.5;
        this.dragging = false;
        this.wakeViewer();
        return;
      }
    }
    this.dragging = true;
    this.dragPointerId = e.pointerId;
    this.dragStartX = this.lastX = e.clientX;
    this.dragStartY = this.lastY = e.clientY;
    this.dragMoved = false;
    this.wakeViewer();
    try {
      (e.target as Element)?.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.mode === 'orbit') return;
    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      this.activeTouches.set(e.pointerId, {x: e.clientX, y: e.clientY});
      if (this.activeTouches.size === 2) {
        const pts = Array.from(this.activeTouches.values());
        const midY = (pts[0].y + pts[1].y) * 0.5;
        const dy = midY - this.lastPinchY;
        this.lastPinchY = midY;
        const yaw = this.yawDeg * DEG2RAD;
        const step = -dy * 0.015;
        this.moveBy(
          this.host.viewer,
          -Math.sin(yaw) * step,
          0,
          -Math.cos(yaw) * step,
        );
        this.applyPoseToViewer(this.host.viewer);
        return;
      }
    }
    const locked = this.isPointerLocked();
    if (!this.dragging && !locked) {
      this.scheduleHoverRing(e);
      return;
    }
    if (this.hoverPoint) this.clearHoverRing();
    if (!locked && e.pointerId !== this.dragPointerId) return;

    const dx = locked ? e.movementX || 0 : e.clientX - this.lastX;
    const dy = locked ? e.movementY || 0 : e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (
      !this.dragMoved &&
      Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) >= 4
    ) {
      this.dragMoved = true;
    }
    const sens = locked ? 0.16 : 0.24;
    if (this.dragMoved) this.bookmarkTransition = null;
    // Pointer Lock is FPS-style (mouse right → turn right). Click/touch drag
    // defaults to "grab the world" (Street View / Matterport / Orbit mode):
    // dragging right pulls the scene right, dragging down pulls it down.
    // `drag-look="fps"` opts click-drag into FPS signs.
    const sign = walkthroughLookSign(locked, this.host.getAttribute?.('drag-look'));
    this.yawDeg += sign * dx * sens;
    this.pitchDeg = Math.max(
      -MAX_PITCH_DEG,
      Math.min(MAX_PITCH_DEG, this.pitchDeg + sign * dy * sens),
    );
    this.applyPoseToViewer(this.host.viewer);
  };

  private readonly onHostPointerUpCapture = (e: PointerEvent): void => {
    if (this.mode === 'orbit') return;
    const canvas = this.host.viewer?.canvas;
    const origTarget = e.composedPath?.()[0] ?? e.target;
    if (canvas && (e.target === canvas || origTarget === canvas)) {
      if (
        !this.dragMoved &&
        /^(tape|both|all)$/i.test(this.host.getAttribute?.('spatial-measure') ?? '')
      ) {
        this.dragMoved = true;
        this.onPointerUp(e);
        return;
      }
      // Prevent ThreeView's bubble-phase pointerup from firing duplicate/stale
      // performMeshPick() clicks after mouse-look drags or walkthrough clicks.
      e.stopPropagation?.();
      this.onPointerUp(e);
    }
  };

  /**
   * Picks the closest visible surface at `(clientX, clientY)` using the cached
   * walkthrough SAH BVH when a standard perspective camera is active, avoiding
   * brute-force `THREE.Raycaster.intersectObjects` on high-poly/instanced GLBs.
   * Falls back to `viewer.raycastFromScreenPoint` for section planes, ortho,
   * stereo SBS, or test mocks without camera matrices.
   */
  private pickScreenPoint(viewer: any, clientX: number, clientY: number): any {
    if (!viewer) return null;
    const cam = viewer.camera;
    const canvas = viewer.canvas;
    const meshes = viewer.meshes;
    const invP: ArrayLike<number> | undefined = cam?.projectionMatrixInverse?.elements;
    const mw: ArrayLike<number> | undefined = cam?.matrixWorld?.elements;
    if (
      Array.isArray(meshes) &&
      meshes.length > 0 &&
      !viewer.stereoSBS &&
      !viewer.clippingActive &&
      !this.host.hasAttribute?.('section-plane') &&
      isIdentityMat4(viewer.modelRootMatrix) &&
      viewer.cameraProjection !== 'orthographic' &&
      invP &&
      invP.length >= 16 &&
      mw &&
      mw.length >= 16 &&
      typeof canvas?.getBoundingClientRect === 'function'
    ) {
      const rect = canvas.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
        const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
        const vw = invP[3]! * ndcX + invP[7]! * ndcY + invP[11]! * 0.5 + invP[15]!;
        if (Math.abs(vw) > 1e-9) {
          const vx = (invP[0]! * ndcX + invP[4]! * ndcY + invP[8]! * 0.5 + invP[12]!) / vw;
          const vy = (invP[1]! * ndcX + invP[5]! * ndcY + invP[9]! * 0.5 + invP[13]!) / vw;
          const vz = (invP[2]! * ndcX + invP[6]! * ndcY + invP[10]! * 0.5 + invP[14]!) / vw;
          const dx = mw[0]! * vx + mw[4]! * vy + mw[8]! * vz;
          const dy = mw[1]! * vx + mw[5]! * vy + mw[9]! * vz;
          const dz = mw[2]! * vx + mw[6]! * vy + mw[10]! * vz;
          const ox = mw[12]!;
          const oy = mw[13]!;
          const oz = mw[14]!;
          const far = Number(cam.far);
          const maxDist = Number.isFinite(far) && far > 1 ? far : 1000;
          const bvhHit = raycastWalkthroughScene(
            meshes,
            [ox, oy, oz],
            [dx, dy, dz],
            maxDist,
            'pick',
            viewer,
          );
          if (!bvhHit) return null;
          return {
            hitPoint: bvhHit.point,
            normal: bvhHit.normal,
            meshIndex: bvhHit.meshIndex,
            meshName: bvhHit.meshName,
            nodeIndex: bvhHit.nodeIndex,
            ...(bvhHit.instanceId !== undefined ? {instanceId: bvhHit.instanceId} : {}),
          };
        }
      }
    }
    return viewer.raycastFromScreenPoint?.(clientX, clientY);
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      const wasPinch = this.activeTouches.size >= 2;
      this.activeTouches.delete(e.pointerId);
      if (wasPinch && this.activeTouches.size < 2 && this.mode !== 'orbit') {
        this.wakeViewer(undefined, true);
      }
    }
    if (!this.dragging || e.pointerId !== this.dragPointerId) return;
    this.dragging = false;
    this.dragPointerId = -1;
    if (this.mode === 'orbit' || this.dragMoved) return;

    const v = this.host.viewer;
    const locked = this.isPointerLocked();
    if (locked) {
      this.interact(v);
      return;
    }

    // 1. Prioritize interactive nodes (doors, drawers, windows, elevators) within reach.
    const hit = this.pickScreenPoint(v, e.clientX, e.clientY);
    if (hit && Array.isArray(hit.hitPoint)) {
      const eye = this.getEyePoint();
      const dist = Math.hypot(
        hit.hitPoint[0] - eye[0],
        hit.hitPoint[1] - eye[1],
        hit.hitPoint[2] - eye[2],
      );
      const mIdx = typeof hit.meshIndex === 'number' ? hit.meshIndex : -1;
      const meshObj = mIdx >= 0 ? v.meshes?.[mIdx] : undefined;
      const nIdx =
        typeof hit.nodeIndex === 'number'
          ? hit.nodeIndex
          : (meshObj?.nodeIndex ?? -1);
      const rayHit: WalkthroughRayHit = {
        distance: dist,
        point: [hit.hitPoint[0], hit.hitPoint[1], hit.hitPoint[2]],
        normal: Array.isArray(hit.normal)
          ? [hit.normal[0], hit.normal[1], hit.normal[2]]
          : [0, 1, 0],
        meshName: String(hit.meshName ?? meshObj?.name ?? ''),
        meshIndex: mIdx,
        nodeIndex: nIdx,
        walkable: isWalkableSurfaceForGlide(hit, meshObj, v),
        mesh: meshObj,
      };
      if (dist <= this.interactDistance) {
        const target = findInteractiveTarget(rayHit, v.gltf);
        if (target) {
          this.dispatchInteract(v, target);
          return;
        }
      }
      // 2. Otherwise, click / tap on a walkable surface -> smooth Matterport-style glide + subtle floor ring.
      if (!this.flying && rayHit.walkable) {
        const dest: [number, number, number] = [
          hit.hitPoint[0],
          hit.hitPoint[1],
          hit.hitPoint[2],
        ];
        const resolved = this.resolveGlideDestination(v, dest);
        if (this.hasGlideHeadroom(v, resolved)) {
          this.bookmarkTransition = null;
          this.velX = this.velY = this.velZ = 0;
          this.glide = {
            from: [this.footPos[0], this.footPos[1], this.footPos[2]],
            to: resolved,
            elapsed: 0,
            duration: GLIDE_DURATION,
          };
          this.glideRing = {
            point: [dest[0], dest[1] + 0.01, dest[2]],
            elapsed: 0,
            duration: 0.45,
          };
          this.updateGlideRing(v, 0);
          this.wakeViewer(v);
        }
      }
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.mode === 'orbit' || e.defaultPrevented || e.isComposing) return;
    const tgt =
      ((typeof e.composedPath === 'function' ? e.composedPath()[0] : null) as HTMLElement | null) ??
      (e.target as HTMLElement | null);
    if (
      tgt &&
      (/^(?:INPUT|TEXTAREA|SELECT)$/i.test(String(tgt.tagName || '')) ||
        tgt.isContentEditable)
    ) {
      return;
    }
    if (hasOpenModalDialog(tgt)) {
      if (this.keys.size) this.keys.clear();
      return;
    }
    if (e.metaKey) return;
    const code = e.code;
    if (code === 'AltLeft' || code === 'AltRight') {
      this.keys.add(code);
      this.altEventHeld = true;
      if (!this.boundCodes.has(code)) return;
    } else if (e.altKey) {
      this.altEventHeld = true;
    } else if (!this.keys.has('AltLeft') && !this.keys.has('AltRight')) {
      this.altEventHeld = false;
    }
    if (e.ctrlKey && code !== 'ControlLeft' && code !== 'ControlRight') return;
    if (!this.boundCodes.has(code) || !this.codeActiveInMode(code)) return;

    const b = (a: WalkthroughAction) => this.codeBound(code, a);
    const noAlt = !e.altKey || code === 'AltLeft' || code === 'AltRight';
    if (
      /^(?:Arrow|Page(?:Up|Down)$|Space$)/.test(code) ||
      (noAlt && code === 'Home')
    ) {
      e.preventDefault?.();
    }
    if (!e.repeat) {
      if (noAlt && e.shiftKey && b('flyToggle')) this.setFlightMode(!this.flying);
      if (noAlt && b('crouch') && !this.flying) {
        this.setCrouching(!this.crouchToggle);
      }
      if (noAlt && b('interact') && !this.flying && this.collision !== 'none') {
        this.interact();
      }
      if (b('jump') && !this.flying && this.collision !== 'none') {
        this.jump();
      }
      if (noAlt && b('levelPitch')) this.levelPitch();
      if (noAlt && b('pointerLock') && typeof document !== 'undefined') {
        if (this.isPointerLocked()) document.exitPointerLock?.();
        else this.host.viewer?.canvas?.requestPointerLock?.();
      }
    }

    if (this.continuousCode(code)) {
      if (this.cancelsBookmarkCode(code)) {
        this.bookmarkTransition = null;
      }
      this.keys.add(code);
      this.wakeViewer();
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    const hadKey = this.keys.delete(e.code);
    if (e.code === 'AltLeft' || e.code === 'AltRight' || !e.altKey) {
      this.altEventHeld = false;
    }
    if (hadKey && this.mode !== 'orbit') {
      this.needsSettleStep = true;
      this.wakeViewer();
    }
  };

  private readonly onBlur = (): void => {
    const had =
      this.keys.size > 0 ||
      this.dragging ||
      this.activeTouches.size > 0 ||
      this.wtMoving();
    this.keys.clear();
    this.activeTouches.clear();
    this.altEventHeld = this.dragging = false;
    this.velX = this.velY = this.velZ = 0;
    if (had && this.mode !== 'orbit') this.wakeViewer(undefined, true);
  };

  private toggleGlobalListeners(on: boolean): void {
    const fn = on ? 'addEventListener' : 'removeEventListener';
    this.host[fn]?.('pointerup', this.onHostPointerUpCapture as EventListener, true);
    if (typeof window !== 'undefined') {
      for (const [ev, h] of [
        ['pointermove', this.onPointerMove],
        ['pointerup', this.onPointerUp],
        ['pointercancel', this.onPointerUp],
        ['keydown', this.onKeyDown],
        ['keyup', this.onKeyUp],
        ['blur', this.onBlur],
      ] as const) {
        window[fn](ev, h as EventListener);
      }
    }
    if (typeof document !== 'undefined') {
      document[fn]?.('pointerlockchange', this.onPointerLockChange);
    }
  }

  private togglePointerTarget(t: EventTarget | null, on: boolean): void {
    const fn = on ? 'addEventListener' : 'removeEventListener';
    t?.[fn]?.('pointerdown', this.onPointerDown as EventListener);
    t?.[fn]?.('wheel', this.onWheel as EventListener, on ? {passive: false} : undefined);
  }

  private attachInputListeners(): void {
    const target: EventTarget = this.host.viewer?.canvas ?? this.host;
    if (this.listenersAttached) {
      if (this.pointerTarget !== target) {
        this.togglePointerTarget(this.pointerTarget, false);
        this.togglePointerTarget(target, true);
        this.pointerTarget = target;
      }
      return;
    }
    this.listenersAttached = true;
    this.pointerTarget = target;
    this.togglePointerTarget(target, true);
    this.toggleGlobalListeners(true);
  }

  private detachInputListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    this.togglePointerTarget(this.pointerTarget, false);
    this.pointerTarget = null;
    this.toggleGlobalListeners(false);
  }
}

const controllers = new WeakMap<object, WalkthroughController>();
const viewerToHost = new WeakMap<object, WalkthroughHostElement>();

function ensureController(el: WalkthroughHostElement): WalkthroughController {
  let ctrl = controllers.get(el);
  if (!ctrl) {
    ctrl = new WalkthroughController(el);
    controllers.set(el, ctrl);
  }
  return ctrl;
}

function controllerForViewer(viewer: any): WalkthroughController | null {
  if (!viewer || typeof viewer !== 'object') return null;
  const cached = viewerToHost.get(viewer);
  if (cached) return controllers.get(cached) ?? null;
  const host = viewer.container as WalkthroughHostElement | undefined;
  if (host && typeof host === 'object') {
    const ctrl = controllers.get(host);
    if (ctrl) {
      viewerToHost.set(viewer, host);
      return ctrl;
    }
  }
  return null;
}

const wtActive = (viewer: any): boolean =>
  Boolean(controllerForViewer(viewer)?.needsContinuousFrame(viewer));

const wtInteracting = (viewer: any): boolean =>
  Boolean(controllerForViewer(viewer)?.needsContinuousFrame(viewer, false));

/**
 * Optional `<three-live>` / `<xr-live>` walkthrough navigation plugin.
 */
export const walkthroughPlugin: ThreeLivePlugin = {
  name: 'three-live-walkthrough',
  onRegister(): void {
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll?.('three-live, xr-live')
      .forEach((node) => walkthroughPlugin.onElementConnected?.(node));
  },
  onElementConnected(host: unknown): void {
    const el = host as WalkthroughHostElement | null;
    if (!el || typeof el !== 'object' || el.__tlWalkthroughInstalled) return;
    el.__tlWalkthroughInstalled = true;
    const ctrl = ensureController(el);
    if (el.viewer) viewerToHost.set(el.viewer, el);
    const c = () => ensureController(el);
    Object.defineProperty(el, 'walkthroughController', {
      configurable: true,
      get: c,
    });
    el.getNavigationMode = () => c().getMode();
    for (const m of [
      'setNavigationMode',
      'setWalkFov',
      'getWalkFov',
      'setArrowKeys',
      'getArrowKeys',
      'setTurnSpeed',
      'getTurnSpeed',
      'setKeyBindings',
      'getKeyBindings',
      'levelPitch',
      'setFlightMode',
      'setCrouching',
      'jump',
      'interact',
      'getBookmarks',
      'setBookmarks',
      'goToBookmark',
      'teleportTo',
    ] as const) {
      (el as any)[m] = (...args: any[]) => (c() as any)[m](...args);
    }
    if (el.viewer && ctrl.getMode() !== 'orbit') {
      ctrl.onModelLoaded(el.viewer);
    }
  },
  onElementDisconnected(host: unknown): void {
    if (!host || typeof host !== 'object') return;
    const ctrl = controllers.get(host);
    if (ctrl) {
      controllers.delete(host);
      ctrl.dispose();
    }
    const el = host as WalkthroughHostElement;
    el.__tlWalkthroughInstalled = false;
  },
  onLoadModel(viewer: any): void {
    controllerForViewer(viewer)?.onModelLoaded(viewer);
  },
  captureViewerState(viewer: any): unknown {
    return controllerForViewer(viewer)?.exportDoorState();
  },
  restoreViewerState(viewer: any, state: unknown): void {
    controllerForViewer(viewer)?.importDoorState(state as never);
  },
  onUpdate(viewer: any, dt: number): void {
    controllerForViewer(viewer)?.step(viewer, dt);
  },
  needsContinuousFrame: wtActive,
  isInteracting: wtInteracting,
  onXRSessionEnd(viewer: unknown): void {
    controllerForViewer(viewer)?.onXRSessionEnd(viewer);
  },
};
